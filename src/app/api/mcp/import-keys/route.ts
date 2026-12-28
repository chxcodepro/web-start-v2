import { appendCards, batchSchema } from "@/lib/api-import";
import { mcpOwner } from "@/lib/mcp-auth";

export const runtime = "nodejs";
export const maxDuration = 60;
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control":"private, no-store" } });

// Only the local bridge posts secrets here. No reveal, deletion, or arbitrary update.
export async function POST(request: Request) {
  if (!mcpOwner(request)) return reply({ error:"unauthorized" },401);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return reply({ error:"json required" },415);
  if (Number(request.headers.get("content-length")) > 2_000_000) return reply({ error:"too large" },413);
  try {
    const raw = await request.text();
    if (raw.length > 2_000_000) return reply({ error:"too large" },413);
    const input = batchSchema.safeParse(JSON.parse(raw));
    if (!input.success) return reply({ error:"invalid batch" },400);
    return reply(await appendCards(input.data));
  } catch { return reply({ error:"import unavailable" },500); }
}
