import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase";
import { seal, unseal } from "@/lib/secret-box";
import { card, encryptedKeys, keyScope } from "@/lib/api-card-format";

function address(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("invalid address");
  return url.origin + url.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
}
export const batchSchema = z.object({
  channels: z.array(z.object({
    name: z.string().trim().min(1).max(80),
    url: z.string().url().max(2048).refine(v => { try { address(v); return true; } catch { return false; } }),
    keys: z.array(z.string().trim().min(8).max(8192).regex(/^[^\s*]+$/)).min(1).max(50)
  }).strict()).min(1).max(40)
}).strict();

async function index() {
  const { data, error } = await getSupabaseAdmin().from("api_cards").select("id,details_encrypted").limit(1000);
  if (error || !data || data.length >= 1000) throw new Error("catalog unavailable");
  return data.map(card);
}
export async function listCards(search = "") {
  const q = search.trim().toLowerCase();
  return (await index()).map(c => ({ name: c.name, host: new URL(c.url).hostname, count: c.keys.length }))
    .filter(c => (c.name + " " + c.host).toLowerCase().includes(q));
}

// A stable opaque ID prevents two concurrent imports creating duplicate cards.
function importId(url: string) {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) throw new Error("missing configuration");
  const bytes = createHmac("sha256", secret).update("api-card-import:" + url).digest().subarray(0,16);
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  return bytes.toString("hex").replace(/^(........)(....)(....)(....)(.*)$/, "$1-$2-$3-$4-$5");
}

export async function appendCards(input: z.infer<typeof batchSchema>) {
  const catalog = await index();
  const table = getSupabaseAdmin().from("api_cards");
  const results = [];
  const handled = new Set<string>();
  for (const [position, entry] of input.channels.entries()) {
    try {
      const target = address(entry.url);
      const matches = catalog.filter(c => {
        try { return address(c.url) === target; } catch { return false; }
      });
      if (handled.has(target) || matches.length > 1) {
        results.push({ position, status: "ambiguous" }); continue;
      }
      handled.add(target);
      const existing = matches[0];
      const id = existing?.id ?? importId(target);
      let prefix = "";
      let encrypted: Record<string,string> = {};
      const seen = new Set<string>();
      const keys = existing?.keys.slice() ?? [];
      if (existing) {
        const { data, error } = await table.select("id,details_encrypted,api_key_encrypted").eq("id",id).single();
        if (error || !data || card(data).revision !== existing.revision) throw new Error("changed");
        encrypted = encryptedKeys(id, data.api_key_encrypted);
        prefix = data.details_encrypted.split(".",3).join(".").replaceAll("_","\\_");
        for (const key of keys) seen.add(unseal(keyScope(id,key.id),encrypted[key.id]));
      }
      const additions = [...new Set(entry.keys)].filter(key => !seen.has(key));
      if (keys.length + additions.length > 50) { results.push({ position, status:"capacity" }); continue; }
      for (const value of additions) {
        const keyId = randomUUID();
        encrypted[keyId] = seal(keyScope(id,keyId),value);
        keys.push({ id:keyId, label:"" });
      }
      if (additions.length) {
        const info = { name:existing?.name ?? entry.name, url:existing?.url ?? entry.url, keys, revision:randomUUID() };
        const values = { details_encrypted:seal("api-card:"+id+":details",JSON.stringify(info)), api_key_encrypted:JSON.stringify(encrypted) };
        const query = existing ? table.update(values).eq("id",id).like("details_encrypted",prefix+".%") : table.insert({ id, ...values });
        const { data,error } = await query.select("id,details_encrypted,api_key_encrypted").single();
        if (error || !data || card(data).revision !== info.revision) throw new Error("write");
        const saved = encryptedKeys(id,data.api_key_encrypted);
        for (const key of keys) if (saved[key.id] !== encrypted[key.id]) throw new Error("verification");
      }
      results.push({ position, status:"ok", added:additions.length, duplicates:entry.keys.length-additions.length, total:keys.length });
    } catch { results.push({ position, status:"conflict_or_error" }); }
  }
  return { results };
}
