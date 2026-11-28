// MCP 接口冒烟测试：不起服务，直接调用 /api/mcp 路由，用替换后的 fetch 模拟 Supabase（PostgREST）和 GitHub
// 覆盖访客 / 管理员的工具列表、令牌校验，以及每个写入工具的主要路径
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";

const source = new URL("../src/", import.meta.url);
// next/cache 在路由之外没有请求上下文，换成直通的桩；其余 next 子模块补上 .js 扩展名
const cacheStub = `data:text/javascript,${encodeURIComponent("export const revalidated = globalThis.__revalidated ??= []; export function revalidateTag(tag) { revalidated.push(tag); } export function unstable_cache(fn) { return fn; }")}`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, source).href, context);
    if (specifier === "next/cache") return { url: cacheStub, shortCircuit: true };
    if (specifier === "next/navigation" || specifier === "next/server") return nextResolve(`${specifier}.js`, context);
    return nextResolve(specifier, context);
  }
});

process.env.SUPABASE_URL = "https://db.smoke.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_smoke";
process.env.GITHUB_TOKEN = "github_smoke";
process.env.MCP_TOKEN = "mcp-smoke-token";
for (const key of ["AI_BASE_URL", "AI_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];

// ---------- 内存数据库 ----------
const tables = {
  groups: [
    { id: randomUUID(), kind: "bookmark", name: "开发", sort_order: 0, is_public: true },
    { id: randomUUID(), kind: "github", name: "AI 工具", sort_order: 0, is_public: true }
  ],
  bookmarks: [],
  github_stars: []
};
const [devGroup, aiGroup] = tables.groups;
tables.bookmarks.push({ id: randomUUID(), group_id: devGroup.id, title: "MDN", url: "https://developer.mozilla.org/", description: null, favicon_url: null, tags: [], sort_order: 0, is_public: true });
tables.github_stars.push({ id: randomUUID(), github_repo_id: 1, group_id: null, full_name: "acme/old-tool", display_name: null, html_url: "https://github.com/acme/old-tool", description: "Old tool", language: "Go", topics: [], stars_count: 5, owner_avatar_url: null, tags: [], note: "旧工具", sort_order: 0, is_public: true, is_active: true, starred_at: "2026-01-01T00:00:00Z", synced_at: null });

const githubStarred = new Set(["acme/old-tool"]);
const githubRepos = { "acme/new-agent": { id: 42, full_name: "acme/new-agent", html_url: "https://github.com/acme/new-agent", description: "An agent framework", language: "TypeScript", topics: ["agent", "llm"], stargazers_count: 1200, updated_at: "2026-11-01T00:00:00Z", pushed_at: "2026-11-20T00:00:00Z", owner: { avatar_url: null } } };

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

async function database(request, url) {
  const table = url.pathname.replace("/rest/v1/", "");
  const rows = tables[table];
  if (!rows) return new Response(JSON.stringify({ message: "no table" }), { status: 404 });
  const params = [...url.searchParams.entries()];
  const select = url.searchParams.get("select");
  const matched = filterRows(rows, params);
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": `*/${matched.length}` } });
  if (request.method === "GET") {
    const order = url.searchParams.get("order");
    const sorted = order ? [...matched].sort((a, b) => a[order.split(".")[0]] - b[order.split(".")[0]]) : matched;
    return reply(sorted, request, select);
  }
  const body = request.method === "DELETE" ? null : JSON.parse(await request.text());
  if (request.method === "POST") {
    const created = (Array.isArray(body) ? body : [body]).map((values) => ({ id: randomUUID(), tags: [], sort_order: 0, is_public: true, note: null, display_name: null, ...values }));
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
}

function github(request, url) {
  const starred = url.pathname.match(/^\/user\/starred\/(.+)$/);
  if (starred) {
    if (request.method === "PUT") githubStarred.add(starred[1]);
    if (request.method === "DELETE") githubStarred.delete(starred[1]);
    return new Response(null, { status: 204 });
  }
  const repo = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)$/);
  if (repo) {
    const data = githubRepos[repo[1].toLowerCase()];
    return data ? Response.json(data) : new Response("{}", { status: 404 });
  }
  return new Response("{}", { status: 404 });
}

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === "db.smoke.test") return database(request, url);
  if (url.hostname === "api.github.com") return github(request, url);
  // 网站标题抓取：其他网址一律当成拿不到
  return new Response("", { status: 503 });
};

// ---------- 调用 MCP ----------
const route = await import("../src/app/api/mcp/route.ts");
let nextId = 0;

async function rpc(method, params, token) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await route.POST(new Request("https://start.smoke.test/api/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }) }));
  const text = await response.text();
  if (response.status !== 200) return { status: response.status, text };
  const payload = text.includes("data:") ? text.split("\n").find((line) => line.startsWith("data:")).slice(5) : text;
  return { status: response.status, body: JSON.parse(payload) };
}

async function tool(name, args) {
  const { body } = await rpc("tools/call", { name, arguments: args }, process.env.MCP_TOKEN);
  assert.ok(body.result, `${name} 没有返回结果：${JSON.stringify(body)}`);
  const text = body.result.content[0].text;
  return { isError: Boolean(body.result.isError), text, data: body.result.isError ? null : JSON.parse(text) };
}

const toolNames = (response) => response.body.result.tools.map((item) => item.name).sort();

const anonymous = await rpc("tools/list", {});
assert.deepEqual(toolNames(anonymous), ["collection_overview", "get_star_details", "list_bookmarks", "list_stars"], "访客只能看到读取工具");
const owner = await rpc("tools/list", {}, process.env.MCP_TOKEN);
assert.ok(toolNames(owner).includes("star_repo") && toolNames(owner).includes("delete_bookmark"), "管理员能看到写入工具");
assert.equal(owner.body.result.tools.find((item) => item.name === "delete_bookmark").annotations.destructiveHint, true);
assert.equal((await rpc("tools/list", {}, "wrong")).status, 401, "错误令牌直接拒绝");
const anonymousWrite = await rpc("tools/call", { name: "add_bookmark", arguments: { url: "https://example.org", group: "开发" } });
assert.ok(anonymousWrite.body.error || anonymousWrite.body.result?.isError, "访客调用写入工具会失败");
assert.equal(tables.bookmarks.length, 1);

// Star 一个新仓库并放进不存在的分组：GitHub 上已 Star、数据库新增、分组自动新建
const starred = await tool("star_repo", { repo: "https://github.com/acme/new-agent", group: "智能体" });
assert.equal(starred.isError, false, starred.text);
assert.equal(starred.data.createdGroup, "智能体");
assert.ok(githubStarred.has("acme/new-agent"));
const newStar = tables.github_stars.find((row) => row.full_name === "acme/new-agent");
assert.equal(newStar.group_id, tables.groups.find((group) => group.name === "智能体").id);
assert.deepEqual(newStar.topics, ["agent", "llm"]);
assert.ok(globalThis.__revalidated.includes("github-stars"));

assert.match((await tool("star_repo", { repo: "acme/missing" })).text, /没有找到仓库/);

const updated = await tool("update_star", { repo: "acme/new-agent", note: "智能体框架", group: "AI 工具", isPublic: false });
assert.equal(updated.isError, false, updated.text);
assert.equal(newStar.note, "智能体框架");
assert.equal(newStar.group_id, aiGroup.id);
assert.equal(newStar.is_public, false);

const moved = await tool("move_items", { kind: "github", items: ["acme/old-tool", "nope/nope"], group: "ai工具" });
assert.deepEqual(moved.data.moved, ["acme/old-tool"]);
assert.deepEqual(moved.data.notFound, ["nope/nope"]);
assert.equal(tables.github_stars.find((row) => row.full_name === "acme/old-tool").group_id, aiGroup.id);

const unstarred = await tool("unstar_repo", { repo: "acme/old-tool" });
assert.equal(unstarred.isError, false, unstarred.text);
assert.equal(githubStarred.has("acme/old-tool"), false);
assert.equal(tables.github_stars.find((row) => row.full_name === "acme/old-tool").is_active, false);

// 书签：标题抓不到时用域名，重复网址拦下，修改、删除
const added = await tool("add_bookmark", { url: "https://www.example.org/docs/", group: "文档" });
assert.equal(added.isError, false, added.text);
assert.equal(added.data.added.title, "example.org");
assert.equal(added.data.createdGroup, "文档");
assert.match((await tool("add_bookmark", { url: "https://example.org/docs", group: "开发" })).text, /已经收藏过/);
assert.match((await tool("add_bookmark", { url: "javascript:alert(1)", group: "开发" })).text, /http/);

const edited = await tool("update_bookmark", { bookmark: "https://example.org/docs", title: "示例文档", group: "开发", tags: ["docs"] });
assert.equal(edited.isError, false, edited.text);
const bookmark = tables.bookmarks.find((row) => row.url === "https://www.example.org/docs/");
assert.equal(bookmark.title, "示例文档");
assert.equal(bookmark.group_id, devGroup.id);

assert.equal((await tool("delete_bookmark", { bookmark: "示例文档" })).isError, false);
assert.equal(tables.bookmarks.some((row) => row.title === "示例文档"), false);
assert.match((await tool("delete_bookmark", { bookmark: "不存在" })).text, /没有找到书签/);

// 分组
assert.equal((await tool("create_group", { kind: "bookmark", name: "「工具」" })).data.created.name, "工具");
assert.match((await tool("create_group", { kind: "bookmark", name: "工具" })).text, /已经有/);
assert.equal((await tool("rename_group", { kind: "bookmark", group: "工具", newName: "常用工具" })).data.renamed.to, "常用工具");
assert.match((await tool("rename_group", { kind: "github", group: "未分组", newName: "x" })).text, /不能改名/);

// 读取工具看到的是写入后的数据
const listed = await tool("list_stars", { group: "AI 工具" });
assert.deepEqual(listed.data.items.map((item) => item.repo), ["acme/new-agent"]);

console.log("MCP 冒烟测试通过：访客 / 管理员工具列表、令牌校验和 9 个写入工具");
