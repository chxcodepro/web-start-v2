// 冒烟测试共用：注册路径别名和 next 模块桩，提供一个内存里的 Supabase（PostgREST）模拟
// 用法：先 setupHooks()，再用 createMockDatabase(tables) 得到处理 db.smoke.test 请求的函数
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";

export const DATABASE_HOST = "db.smoke.test";

export function setupHooks({ simulateWarmCache = false } = {}) {
  const source = new URL("../src/", import.meta.url);
  // 模拟后台更新结束前的旧快照，避免直通桩掩盖写入后第一次读取过期的问题。
  const cacheStub = `data:text/javascript,${encodeURIComponent(`
    export const revalidated = globalThis.__revalidated ??= [];
    export function revalidateTag(tag) { revalidated.push(tag); }
    export function unstable_cache(fn) {
      if (!${simulateWarmCache}) return fn;
      const snapshots = new Map();
      return async (...args) => {
        const key = JSON.stringify(args);
        if (!snapshots.has(key)) snapshots.set(key, await fn(...args));
        return snapshots.get(key);
      };
    }
  `)}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, source).href, context);
      if (specifier === "next/cache") return { url: cacheStub, shortCircuit: true };
      if (specifier === "next/navigation" || specifier === "next/server") return nextResolve(`${specifier}.js`, context);
      return nextResolve(specifier, context);
    }
  });
  process.env.SUPABASE_URL = `https://${DATABASE_HOST}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_smoke";
}

function parseValue(raw) {
  if (raw === "null") return null;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw.replace(/^"(.*)"$/, "$1");
}

function filterRows(rows, params) {
  return rows.filter((row) => {
    for (const [column, expression] of params) {
      if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(column)) continue;
      const [op, ...rest] = expression.split(".");
      const raw = rest.join(".");
      if (op === "eq" && String(row[column]) !== String(parseValue(raw))) return false;
      if (op === "like" && raw.endsWith("%") && !String(row[column]).startsWith(raw.slice(0, -1).replaceAll("\\_", "_"))) return false;
      if (op === "is" && row[column] !== parseValue(raw)) return false;
      if (op === "in" && !raw.replace(/^\(|\)$/g, "").split(",").map(parseValue).map(String).includes(String(row[column]))) return false;
    }
    return true;
  });
}

function project(row, select) {
  if (!select || select === "*") return { ...row };
  return Object.fromEntries(select.split(",").map((column) => [column.trim(), row[column.trim()] ?? null]));
}

function reply(rows, request, select, status = 200) {
  const headers = new Headers({ "content-type": "application/json", "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
  const accept = request.headers.get("accept") ?? "";
  const data = rows.map((row) => project(row, select));
  if (accept.includes("vnd.pgrst.object")) {
    if (data.length !== 1) return new Response(JSON.stringify({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `${data.length} rows`, hint: null }), { status: 406, headers });
    return new Response(JSON.stringify(data[0]), { status, headers });
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function createMockDatabase(tables) {
  let sequence = 0;
  return async function database(request, url) {
  const table = url.pathname.replace("/rest/v1/", "");
  const rows = tables[table];
  if (!rows) return new Response(JSON.stringify({ code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }), { status: 404 });
  const params = [...url.searchParams.entries()];
  const select = url.searchParams.get("select");
  const matched = filterRows(rows, params);
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": `*/${matched.length}` } });
  if (request.method === "GET") {
    const order = url.searchParams.get("order");
    const column = order?.split(".")[0];
    const sorted = column ? [...matched].sort((a, b) => (typeof a[column] === "number" ? a[column] - b[column] : String(a[column]).localeCompare(String(b[column])))) : matched;
    return reply(sorted, request, select);
  }
  const body = request.method === "DELETE" ? null : JSON.parse(await request.text());
  if (request.method === "POST") {
    const created = (Array.isArray(body) ? body : [body]).map((values) => ({ id: randomUUID(), tags: [], sort_order: 0, is_public: true, note: null, display_name: null, created_at: `2026-01-01T00:00:${String(sequence++).padStart(2, "0")}Z`, ...values }));
    rows.push(...created);
    return reply(created, request, select, 201);
  }
  if (request.method === "PATCH") {
    for (const row of matched) Object.assign(row, body);
    return reply(matched, request, select);
  }
  if (request.method === "DELETE") {
    tables[table] = rows.filter((row) => !matched.includes(row));
    return reply(matched, request, select);
  }
  return new Response("unsupported", { status: 405 });
  };
}

