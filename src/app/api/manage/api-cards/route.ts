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
const create = details.extend({ action: z.literal("create"), apiKey });
const reveal = identifier.extend({ action: z.literal("reveal") });
const update = details.extend({ ...identifier.shape, apiKey: apiKey.optional() });
const post = z.discriminatedUnion("action", [create, reveal]);

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function check(error: { code: string } | null) {
  if (error) throw error;
}

function card(row: { id: string; details_encrypted: string }) {
  const plain = unseal(`api-card:${row.id}:details`, row.details_encrypted);
  return { id: row.id, ...details.parse(JSON.parse(plain)) };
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
      const { data, error } = await table.select("api_key_encrypted").eq("id", input.id).single();
      check(error);
      return json({ apiKey: unseal(`api-card:${input.id}:key`, data!.api_key_encrypted) });
    }

    const id = "id" in input ? input.id : randomUUID();
    const values = {
      details_encrypted: seal(`api-card:${id}:details`, JSON.stringify({ name: input.name, url: input.url })),
      ...(input.apiKey && { api_key_encrypted: seal(`api-card:${id}:key`, input.apiKey) })
    };
    const query = "id" in input ? table.update(values).eq("id", id) : table.insert({ id, ...values });
    const { data, error } = await query.select(columns).single();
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
