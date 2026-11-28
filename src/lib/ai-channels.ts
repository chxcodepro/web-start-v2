import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { buildAiConfig, providerPresets, requestAiJson, resolveAiConfig, type AiConfig } from "@/lib/ai";
import { getSupabaseAdmin, hasDatabaseConfig } from "@/lib/supabase";

// 网页上配置的 AI 渠道：存在 Supabase 的 ai_channels 表，可以保存多个、随时切换生效的那个
// 有生效的网页渠道时优先用它，没有时回退到环境变量（AI_BASE_URL 等）
// 密钥用 AUTH_SECRET 派生的密钥加密保存，接口只返回末尾几位用于辨认

export class ChannelError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const PROVIDERS = ["auto", "deepseek", "openai", "anthropic", "gemini", "compatible"] as const;
export type ChannelProvider = (typeof PROVIDERS)[number];
export const REASONING_EFFORTS = ["", "none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export interface ChannelInput {
  name: string;
  provider: ChannelProvider;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  reasoningEffort?: string;
}

export interface ChannelView {
  id: string;
  name: string;
  provider: ChannelProvider;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  apiKeyHint: string;
  isActive: boolean;
  // 按地址识别后的实际渠道和模型，方便在列表里显示
  resolved: { label: string; model: string } | { error: string };
}

type ChannelRow = {
  id: string; name: string; provider: string; base_url: string; model: string | null; reasoning_effort: string | null;
  api_key_encrypted: string; api_key_hint: string | null; is_active: boolean;
};

// ---------- 密钥加密 ----------

function secretKey() {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) throw new ChannelError("服务端没有配置 AUTH_SECRET，无法加密保存密钥", 503);
  return createHash("sha256").update(`start-web:ai-channel:${secret}`).digest();
}

export function encryptSecret(plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptSecret(stored: string) {
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new ChannelError("保存的密钥格式不对，请重新填写");
  try {
    const decipher = createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // AUTH_SECRET 换过之后旧密钥就解不开了
    throw new ChannelError("保存的密钥无法解密（可能更换过 AUTH_SECRET），请重新填写密钥");
  }
}

export function keyHint(key: string) {
  const trimmed = key.trim();
  return trimmed.length <= 8 ? "已保存" : `…${trimmed.slice(-4)}`;
}

// ---------- 读写 ----------

function db() {
  if (!hasDatabaseConfig()) throw new ChannelError("服务端没有配置数据库，只能用环境变量配置 AI", 503);
  return getSupabaseAdmin();
}

// 还没执行 004_ai_channels.sql 时 PostgREST 报找不到表
function isMissingTable(error: { code?: string; message?: string }) {
  return error.code === "PGRST205" || error.code === "42P01" || (/ai_channels/.test(error.message ?? "") && /not find|does not exist/i.test(error.message ?? ""));
}

const MIGRATION_HINT = "数据库里还没有 ai_channels 表，请先在 Supabase SQL Editor 执行 supabase/migrations/004_ai_channels.sql";

function resolvedSummary(input: { baseUrl: string; provider: string; model?: string | null; reasoningEffort?: string | null }) {
  // 只为了显示识别结果，密钥随便填一个占位
  const result = buildAiConfig({ baseUrl: input.baseUrl, apiKey: "placeholder", provider: input.provider, model: input.model ?? "", reasoningEffort: input.reasoningEffort ?? "" });
  return "error" in result ? { error: result.error } : { label: result.config.label, model: result.config.model };
}

function toView(row: ChannelRow): ChannelView {
  const provider = (PROVIDERS as readonly string[]).includes(row.provider) ? row.provider as ChannelProvider : "auto";
  return {
    id: row.id,
    name: row.name,
    provider,
    baseUrl: row.base_url,
    model: row.model ?? "",
    reasoningEffort: row.reasoning_effort ?? "",
    apiKeyHint: row.api_key_hint ?? "已保存",
    isActive: row.is_active,
    resolved: resolvedSummary({ baseUrl: row.base_url, provider, model: row.model, reasoningEffort: row.reasoning_effort })
  };
}

async function selectRows() {
  const { data, error } = await db().from("ai_channels").select("*").order("created_at");
  if (error) {
    if (isMissingTable(error)) throw new ChannelError(MIGRATION_HINT, 409);
    throw error;
  }
  return (data ?? []) as ChannelRow[];
}

function envSummary() {
  const env = resolveAiConfig();
  return "error" in env ? { configured: false as const } : { configured: true as const, label: env.config.label, model: env.config.model };
}

export async function listChannels() {
  const rows = await selectRows();
  return { channels: rows.map(toView), env: envSummary(), providers: providerPresets() };
}

function normalizeInput(input: ChannelInput) {
  const name = input.name.trim().slice(0, 40);
  if (!name) throw new ChannelError("请填写渠道名称");
  if (!(PROVIDERS as readonly string[]).includes(input.provider)) throw new ChannelError("接口格式不正确");
  const effort = (input.reasoningEffort ?? "").trim().toLowerCase();
  if (!(REASONING_EFFORTS as readonly string[]).includes(effort)) throw new ChannelError("推理强度不正确");
  return { name, provider: input.provider, baseUrl: input.baseUrl.trim(), model: (input.model ?? "").trim().slice(0, 120), reasoningEffort: effort };
}

// 保存前先按同样的规则生成一次配置，地址、模型有问题当场告诉用户
function validate(values: ReturnType<typeof normalizeInput>, apiKey: string) {
  const result = buildAiConfig({ ...values, apiKey });
  if ("error" in result) throw new ChannelError(result.error);
  return result.config;
}

export async function createChannel(input: ChannelInput) {
  const values = normalizeInput(input);
  const apiKey = input.apiKey?.trim() ?? "";
  if (!apiKey) throw new ChannelError("请填写密钥");
  validate(values, apiKey);
  const rows = await selectRows();
  // 第一个渠道直接生效，省得再点一次
  const isActive = !rows.some((row) => row.is_active);
  const { data, error } = await db().from("ai_channels").insert({
    name: values.name, provider: values.provider, base_url: values.baseUrl, model: values.model || null, reasoning_effort: values.reasoningEffort || null,
    api_key_encrypted: encryptSecret(apiKey), api_key_hint: keyHint(apiKey), is_active: isActive
  }).select("*").single();
  if (error) throw error;
  return toView(data as ChannelRow);
}

async function requireRow(id: string) {
  const { data, error } = await db().from("ai_channels").select("*").eq("id", id).maybeSingle();
  if (error) {
    if (isMissingTable(error)) throw new ChannelError(MIGRATION_HINT, 409);
    throw error;
  }
  if (!data) throw new ChannelError("没有找到这个渠道，请刷新后再试", 404);
  return data as ChannelRow;
}

// 密钥留空表示不修改
export async function updateChannel(id: string, input: ChannelInput) {
  const row = await requireRow(id);
  const values = normalizeInput(input);
  const newKey = input.apiKey?.trim() ?? "";
  validate(values, newKey || decryptSecret(row.api_key_encrypted));
  const { data, error } = await db().from("ai_channels").update({
    name: values.name, provider: values.provider, base_url: values.baseUrl, model: values.model || null, reasoning_effort: values.reasoningEffort || null,
    ...(newKey ? { api_key_encrypted: encryptSecret(newKey), api_key_hint: keyHint(newKey) } : {})
  }).eq("id", id).select("*").single();
  if (error) throw error;
  return toView(data as ChannelRow);
}

export async function deleteChannel(id: string) {
  await requireRow(id);
  const { error } = await db().from("ai_channels").delete().eq("id", id);
  if (error) throw error;
}

// id 为 null 时不用网页渠道，回到环境变量
export async function activateChannel(id: string | null) {
  if (id) await requireRow(id);
  const { error: clearError } = await db().from("ai_channels").update({ is_active: false }).eq("is_active", true);
  if (clearError) throw clearError;
  if (id) {
    const { error } = await db().from("ai_channels").update({ is_active: true }).eq("id", id);
    if (error) throw error;
  }
}

// ---------- 实际使用 ----------

export type LoadedAiConfig = ({ config: AiConfig } | { error: string }) & { source: "web" | "env"; channelName?: string };

// 翻译备注、「AI 分析」都走这里：网页上生效的渠道优先，没有时用环境变量
export async function loadAiConfig(): Promise<LoadedAiConfig> {
  if (hasDatabaseConfig()) {
    const { data, error } = await getSupabaseAdmin().from("ai_channels").select("*").eq("is_active", true).maybeSingle();
    if (error && !isMissingTable(error)) {
      console.error("[ai-channels] 读取网页渠道失败，改用环境变量", error);
    } else if (data) {
      const row = data as ChannelRow;
      try {
        const result = buildAiConfig({ baseUrl: row.base_url, apiKey: decryptSecret(row.api_key_encrypted), provider: row.provider, model: row.model ?? "", reasoningEffort: row.reasoning_effort ?? "" });
        return { ...result, source: "web", channelName: row.name };
      } catch (cause) {
        return { error: cause instanceof Error ? cause.message : "网页渠道配置有误", source: "web", channelName: row.name };
      }
    }
  }
  return { ...resolveAiConfig(), source: "env" };
}

const pingSchema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };

// 测试连接：发一个最小的 JSON 请求，确认地址、密钥、模型都能用
export async function testChannel(input: ChannelInput & { id?: string }) {
  const values = normalizeInput(input);
  let apiKey = input.apiKey?.trim() ?? "";
  if (!apiKey && input.id) apiKey = decryptSecret((await requireRow(input.id)).api_key_encrypted);
  if (!apiKey) throw new ChannelError("请填写密钥");
  const config = validate(values, apiKey);
  const started = Date.now();
  await requestAiJson(config, [
    { role: "system", content: "你是接口连通性测试，只输出 JSON。" },
    { role: "user", content: "输出 {\"ok\": true}" }
  ], { maxTokens: 512, timeoutMs: 25_000, schema: pingSchema });
  return { ok: true, provider: config.label, model: config.model, ms: Date.now() - started };
}
