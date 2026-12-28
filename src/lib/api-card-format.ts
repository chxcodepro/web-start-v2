import { z } from "zod";
import { unseal } from "@/lib/secret-box";

export const identifier = z.object({ id: z.uuid().toLowerCase() });
export const details = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().max(2048).regex(/^https?:\/\//i).refine(value => {
    try {
      const url = new URL(value);
      return !url.username && !url.password && !/\s/.test(value);
    } catch { return false; }
  })
});
export const apiKey = z.string().trim().min(1).max(8192);
export const label = z.string().trim().max(40).default("");
export const keyInfo = identifier.extend({ label });
const savedDetails = details.extend({
  keys: z.array(keyInfo).min(1).optional(), revision: z.uuid().optional()
});
export function card(row: { id: string; details_encrypted: string }) {
  const plain = unseal(`api-card:${row.id}:details`, row.details_encrypted);
  const info = savedDetails.parse(JSON.parse(plain));
  return { id: row.id, ...info, revision: info.revision ?? row.id, keys: info.keys ?? [{ id: row.id, label: "" }] };
}

// 旧卡片只有一段密文，沿用卡片 ID 作为原密钥的 ID，追加时无需解密原密钥。
export function encryptedKeys(id: string, stored: string): Record<string, string> {
  if (stored.startsWith("v1.")) return { [id]: stored };
  return z.record(z.uuid(), z.string()).parse(JSON.parse(stored));
}

export function keyScope(id: string, keyId: string) {
  return keyId === id ? `api-card:${id}:key` : `api-card:${id}:key:${keyId}`;
}
