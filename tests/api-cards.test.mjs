import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createMockDatabase, DATABASE_HOST, setupHooks } from "./smoke-support.mjs";

setupHooks();
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/auth") return {
      url: "data:text/javascript,export async function auth(){return globalThis.testCardSession}",
      shortCircuit: true
    };
    return next(specifier, context);
  }
});
Object.assign(process.env, {
  AUTH_SECRET: "local-card-secret", AUTH_GITHUB_ID: "fixture", AUTH_GITHUB_SECRET: "fixture", GITHUB_OWNER_LOGIN: "owner"
});
const route = await import("../src/app/api/manage/api-cards/route.ts");

async function call(method, body, headers = {}) {
  const response = await route[method](new Request("https://example.test/api/manage/api-cards", {
    method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
  }));
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  return { status: response.status, data: await response.json() };
}

test("API 卡片只允许站主访问，列表不读取密钥，更新可保留或替换密钥", async t => {
  const tables = { api_cards: [] };
  const database = createMockDatabase(tables);
  const queries = [];
  t.mock.method(globalThis, "fetch", (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.hostname, DATABASE_HOST);
    queries.push(url.searchParams.get("select"));
    return database(request, url);
  });

  const payload = { action: "create", name: "服务 A", url: "https://fixture.example/v1?a=1", apiKey: "fixture-private-key" };
  for (const session of [null, { user: { login: "someone-else" } }]) {
    globalThis.testCardSession = session;
    for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
      assert.equal((await call(method, method === "GET" ? undefined : payload)).status, 401);
    }
  }
  globalThis.testCardSession = { user: { login: "Owner" } };
  assert.equal((await call("POST", payload, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await call("POST", payload, { "Content-Type": "text/plain" })).status, 415);
  for (const invalid of [{ name: " " }, { url: "javascript:void(0)" }, { url: "https://user:password@example.test" }, { apiKey: "" }]) {
    assert.equal((await call("POST", { ...payload, ...invalid })).status, 400);
  }
  assert.equal(queries.length, 0);
  const { data: { card } } = await call("POST", payload);
  const { id } = card;
  assert.deepEqual(card, { id, name: payload.name, url: payload.url });
  const row = tables.api_cards[0];
  for (const value of [payload.name, payload.url, payload.apiKey]) assert.ok(!JSON.stringify(row).includes(value));
  assert.deepEqual((await call("GET")).data, { cards: [card] });
  assert.equal(queries.at(-1), "id,details_encrypted");
  const reveal = () => call("POST", { action: "reveal", id });
  const cipher = row.api_key_encrypted;
  assert.equal((await call("PATCH", { ...card, name: "重命名" })).data.card.name, "重命名");
  assert.equal(row.api_key_encrypted, cipher);
  assert.deepEqual((await reveal()).data, { apiKey: payload.apiKey });
  await call("PATCH", { ...card, apiKey: "replacement" });
  assert.deepEqual((await reveal()).data, { apiKey: "replacement" });
  row.api_key_encrypted = row.details_encrypted;
  assert.equal((await reveal()).status, 500);
  assert.equal((await call("DELETE", { id })).status, 200);
  assert.equal((await reveal()).status, 404);
  assert.deepEqual((await call("GET")).data, { cards: [] });
  delete tables.api_cards;
  assert.equal((await call("GET")).status, 409);
});
