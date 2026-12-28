import { createHash, timingSafeEqual } from "node:crypto";

export function mcpOwner(request: Request) {
  const expected = process.env.MCP_TOKEN?.trim();
  const actual = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!expected || /^<.*>$/.test(expected) || !actual) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}
