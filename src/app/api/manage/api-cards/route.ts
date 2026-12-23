import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isAuthConfigured, requireOwner } from "@/lib/owner";
import { seal, unseal } from "@/lib/secret-box";
import { getSupabaseAdmin, hasDatabaseConfig } from "@/lib/supabase";

const identifier = z.object({ id: z.uuid().toLowerCase() });
const details = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().max(2048).regex(/^https?:\/\//i).refine(value => {
    try {
      const url = new URL(value);
      return !url.username && !url.password && !/\s/.test(value);
    } catch { return false; }
  })
});
const apiKey = z.string().trim().min(1).max(8192);
const label = z.string().trim().max(40).default("");
const keyInfo = identifier.extend({ label });
const savedDetails = details.extend({
  keys: z.array(keyInfo).min(1).optional(), revision: z.uuid().optional()
});
const newKey = z.object({ label, apiKey }).strict();
const keyChange = z.union([keyInfo.extend({ apiKey: apiKey.optional() }).strict(), newKey]);
const create = details.extend({
  action: z.literal("create"), apiKey: apiKey.optional(), keys: z.array(newKey).min(1).max(100).optional()
});
const reveal = identifier.extend({ action: z.literal("reveal"), keyId: z.uuid().optional() });
const update = details.extend({
  ...identifier.shape, apiKey: apiKey.optional(), revision: z.uuid().optional(),
  keys: z.array(keyChange).min(1).max(100).optional()
});
const post = z.discriminatedUnion("action", [create, reveal]);

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function check(error: { code: string } | null) {
  if (error) throw error;
}

function card(row: { id: string; details_encrypted: string }) {
  const plain = unseal(`api-card:${row.id}:details`, row.details_encrypted);
  const info = savedDetails.parse(JSON.parse(plain));
  return { id: row.id, ...info, revision: info.revision ?? row.id, keys: info.keys ?? [{ id: row.id, label: "" }] };
}

// 旧卡片只有一段密文，沿用卡片 ID 作为原密钥的 ID，追加时无需解密原密钥。
function encryptedKeys(id: string, stored: string): Record<string, string> {
  if (stored.startsWith("v1.")) return { [id]: stored };
  return z.record(z.uuid(), z.string()).parse(JSON.parse(stored));
}

function keyScope(id: string, keyId: string) {
  return keyId === id ? `api-card:${id}:key` : `api-card:${id}:key:${keyId}`;
}

async function handle(request: Request) {
  if (!isAuthConfigured() || !await requireOwner().catch(() => null)) return json({ error: "请先登录" }, 401);
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return json({ error: "不允许跨站访问" }, 403);
  if (!hasDatabaseConfig()) return json({ error: "尚未配置 Supabase 数据库" }, 503);

  try {
    const table = getSupabaseAdmin().from("api_cards");
    const columns = "id,details_encrypted";
    if (request.method === "GET") {
      const { data, error } = await table.select(columns).order("created_at", { ascending: false });
      check(error);
      return json({ cards: (data ?? []).map(card) });
    }
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
      return json({ error: "需要 JSON 请求" }, 415);
    }
    const body = await request.json().catch(() => null);
    if (request.method === "DELETE") {
      const { id } = identifier.parse(body);
      const { error } = await table.delete().eq("id", id).select("id").single();
      check(error);
      return json({ id });
    }
    const input = request.method === "POST" ? post.parse(body) : update.parse(body);
    if ("action" in input && input.action === "reveal") {
      const { data, error } = await table.select("id,details_encrypted,api_key_encrypted").eq("id", input.id).single();
      check(error);
      const keyId = input.keyId ?? card(data!).keys[0].id;
      const encrypted = encryptedKeys(input.id, data!.api_key_encrypted)[keyId];
      if (!encrypted) return json({ error: "密钥已移除" }, 404);
      return json({ apiKey: unseal(keyScope(input.id, keyId), encrypted) });
    }

    if (input.keys && input.apiKey) return json({ error: "密钥格式有误" }, 400);
    const editing = "id" in input;
    const id = editing ? input.id : randomUUID();
    const conflict = () => json({ error: "卡片已更新，请刷新后再编辑" }, 409);
    let previous: Record<string, string> = {};
    let original: string | undefined;
    let changes: z.infer<typeof keyChange>[] = input.keys ?? [];
    if (editing) {
      const { data, error } = await table.select("id,details_encrypted,api_key_encrypted").eq("id", id).single();
      check(error);
      const current = card(data!);
      if ((input.keys || input.revision) && input.revision !== current.revision) return conflict();
      previous = encryptedKeys(id, data!.api_key_encrypted);
      original = data!.details_encrypted;
      // 兼容仍打开着的单密钥页面，旧版编辑只能替换第一项。
      changes = input.keys ?? current.keys.map((key, i) => ({ ...key, apiKey: i === 0 ? input.apiKey : undefined }));
    } else if (input.apiKey) {
      changes = [{ apiKey: input.apiKey, label: "" }];
    }
    if (!changes.length) return json({ error: "请添加密钥" }, 400);
    const encrypted: Record<string, string> = {};
    const keys = [];
    // 输入框已按行去重。仅在有新值时，在服务端与本卡片保留的密钥比对。
    const seen = new Set<string>();
    if (changes.some(change => change.apiKey)) {
      for (const change of changes) {
        if ("id" in change && !change.apiKey && previous[change.id]) {
          seen.add(unseal(keyScope(id, change.id), previous[change.id]));
        }
      }
    }
    const ids = new Set<string>();
    for (const change of changes) {
      const keyId = "id" in change ? change.id : randomUUID();
      if ("id" in change && (!previous[keyId] || ids.has(keyId))) return json({ error: "密钥无效或重复" }, 400);
      ids.add(keyId);
      if (change.apiKey) {
        if (seen.has(change.apiKey)) continue;
        seen.add(change.apiKey);
      }
      if (keys.length >= 50) return json({ error: "每张卡片最多保存 50 个密钥" }, 400);
      encrypted[keyId] = change.apiKey ? seal(keyScope(id, keyId), change.apiKey) : previous[keyId];
      keys.push({ id: keyId, label: change.label });
    }
    const info = { name: input.name, url: input.url, keys, revision: randomUUID() };
    const values = {
      details_encrypted: seal(`api-card:${id}:details`, JSON.stringify(info)),
      api_key_encrypted: JSON.stringify(encrypted)
    };
    // 每次保存都会生成新的 IV 和认证标签。只匹配这段前缀，避免多密钥卡片超出请求 URL 长度。
    const prefix = original?.split(".", 3).join(".").replaceAll("_", "\\_");
    const query = prefix
      ? table.update(values).eq("id", id).like("details_encrypted", `${prefix}.%`)
      : table.insert({ id, ...values });
    const { data, error } = await query.select(columns).single();
    if (editing && error?.code === "PGRST116") return conflict();
    check(error);
    return json({ card: card(data!) });
  } catch (error) {
    if (error instanceof z.ZodError) return json({ error: "请检查 API 名称、HTTP(S) 地址和 API Key" }, 400);
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code === "PGRST205" || code === "42P01") return json({ error: "请先在 Supabase 执行 005_api_cards.sql" }, 409);
    if (code === "PGRST116") return json({ error: "这张卡片已不存在，请刷新页面" }, 404);
    // 不记录请求体、数据库错误详情或密钥。
    return json({ error: "操作失败，请检查数据库连接及 AUTH_SECRET 配置" }, 500);
  }
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
