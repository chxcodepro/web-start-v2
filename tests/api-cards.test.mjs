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
const { seal } = await import("../src/lib/secret-box.ts");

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
  assert.deepEqual(card, { id, name: payload.name, url: payload.url, revision: card.revision, keys: [{ id: card.keys[0].id, label: "" }] });
  const row = tables.api_cards[0];
  for (const value of [payload.name, payload.url, payload.apiKey]) assert.ok(!JSON.stringify(row).includes(value));
  assert.deepEqual((await call("GET")).data, { cards: [card] });
  assert.equal(queries.at(-1), "id,details_encrypted");
  const reveal = () => call("POST", { action: "reveal", id });
  const cipher = row.api_key_encrypted;
  assert.equal((await call("PATCH", { ...card, name: "重命名" })).data.card.name, "重命名");
  assert.equal(row.api_key_encrypted, cipher);
  assert.deepEqual((await reveal()).data, { apiKey: payload.apiKey });
  await call("PATCH", { id, name: payload.name, url: payload.url, apiKey: "replacement" });
  assert.deepEqual((await reveal()).data, { apiKey: "replacement" });
  row.api_key_encrypted = JSON.stringify({ [card.keys[0].id]: row.details_encrypted });
  assert.equal((await reveal()).status, 500);
  assert.equal((await call("DELETE", { id })).status, 200);
  assert.equal((await reveal()).status, 404);
  assert.deepEqual((await call("GET")).data, { cards: [] });
  delete tables.api_cards;
  assert.equal((await call("GET")).status, 409);
});

test("旧卡片可追加、替换、单独移除密钥，列表和写入响应不返回密钥", async t => {
  globalThis.testCardSession = { user: { login: "owner" } };
  const id = crypto.randomUUID();
  const info = { name: "原服务", url: "https://fixture.example/v1" };
  const original = seal(`api-card:${id}:key`, "old-private-key");
  const row = {
    id, details_encrypted: seal(`api-card:${id}:details`, JSON.stringify(info)),
    api_key_encrypted: original
  };
  const db = createMockDatabase({ api_cards: [row] });
  let concurrentUpdate = false;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const request = new Request(input, init);
    if (request.method === "PATCH") {
      assert.ok(request.url.length < 512);
      if (concurrentUpdate) row.details_encrypted = seal(`api-card:${id}:details`, JSON.stringify(info));
    }
    return db(request, new URL(request.url));
  });
  const reveal = keyId => call("POST", { action: "reveal", id, keyId });
  const [legacy] = (await call("GET")).data.cards;
  assert.equal((await reveal()).data.apiKey, "old-private-key");
  const add = { ...legacy, keys: [...legacy.keys, { label: "备用账号", apiKey: "second-private-key" }] };
  const { data: { card } } = await call("PATCH", add);
  assert.equal(card.keys.length, 2);
  assert.equal(card.keys[1].label, "备用账号");
  assert.equal(JSON.parse(row.api_key_encrypted)[id], original);
  assert.doesNotMatch(JSON.stringify(row), /private-key|备用账号/);
  assert.doesNotMatch(JSON.stringify(card), /private-key/);
  assert.deepEqual((await call("GET")).data.cards, [card]);
  const [first, second] = card.keys;
  assert.equal((await reveal(first.id)).data.apiKey, "old-private-key");
  assert.equal((await reveal(second.id)).data.apiKey, "second-private-key");
  assert.equal((await call("PATCH", add)).status, 409);
  for (const keys of [[], [first, first], [{ id: crypto.randomUUID() }], [{ label: "空白" }], [{ apiKey: " " }]]) {
    assert.equal((await call("PATCH", { ...card, keys })).status, 400);
  }
  const result = await call("PATCH", { ...card, keys: [{ ...second, apiKey: "new-private-key" }] });
  assert.deepEqual(result.data.card.keys, [second]);
  assert.equal((await reveal(first.id)).status, 404);
  assert.equal((await reveal(second.id)).data.apiKey, "new-private-key");
  assert.equal((await reveal()).data.apiKey, "new-private-key");
  assert.equal(Object.keys(JSON.parse(row.api_key_encrypted)).length, 1);
  const created = await call("POST", { ...info, action: "create", keys: [{ apiKey: "one" }, { apiKey: "two" }] });
  assert.equal(created.data.card.keys.length, 2);
  assert.equal((await reveal(created.data.card.keys[0].id)).status, 404);
  assert.equal((await call("POST", { ...info, action: "create", keys: [] })).status, 400);
  concurrentUpdate = true;
  assert.equal((await call("PATCH", result.data.card)).status, 409);
});

test("批量保存按卡片去重，区分大小写，去重后再校验数量，超限不部分写入", async t => {
  globalThis.testCardSession = { user: { login: "owner" } };
  const tables = { api_cards: [] };
  const db = createMockDatabase(tables);
  t.mock.method(globalThis, "fetch", (input, init) => {
    const request = new Request(input, init);
    return db(request, new URL(request.url));
  });
  const info = { name: "批量", url: "https://fixture.example", action: "create" };
  const keys = ["  test-batch  ", "test-batch", "Test-batch"].map(apiKey => ({ apiKey }));
  const { data: { card } } = await call("POST", { ...info, keys });
  assert.equal(card.keys.length, 2);
  const reveal = keyId => call("POST", { action: "reveal", id: card.id, keyId });
  assert.equal((await reveal(card.keys[0].id)).data.apiKey, "test-batch");
  assert.equal((await reveal(card.keys[1].id)).data.apiKey, "Test-batch");
  const extra = Array.from({ length: 48 }, (_, i) => ({ apiKey: `batch-extra-${i}` }));
  const patch = { ...card, keys: [...card.keys, ...keys, ...extra] };
  const { data: { card: full } } = await call("PATCH", patch);
  assert.equal(full.keys.length, 50);
  assert.deepEqual(full.keys.slice(0, 2), card.keys);
  assert.doesNotMatch(JSON.stringify([full, tables]), /test-batch|batch-extra/i);
  const before = JSON.stringify(tables);
  const over = await call("PATCH", { ...full, keys: [...full.keys, { apiKey: "one-too-many" }] });
  assert.equal(over.status, 400);
  assert.match(over.data.error, /50/);
  assert.equal(JSON.stringify(tables), before);
  const duplicate = await call("PATCH", { ...full, keys: [...full.keys, ...extra] });
  assert.deepEqual(duplicate.data.card.keys, full.keys);
  assert.equal((await call("POST", { ...info, keys })).data.card.keys.length, 2);
});
