import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createMockDatabase, DATABASE_HOST, setupHooks } from "./smoke-support.mjs";
setupHooks();
process.env.MCP_TOKEN = randomUUID();
process.env.AUTH_SECRET = randomUUID();
const { POST } = await import("../src/app/api/mcp/import-keys/route.ts");
const { listCards } = await import("../src/lib/api-import.ts");
const { unseal } = await import("../src/lib/secret-box.ts");
const { card, keyScope } = await import("../src/lib/api-card-format.ts");

test("owner-only append, encryption, duplicate retries, preserved names and counts", async t => {
  const tables = {api_cards:[]};
  const database = createMockDatabase(tables);
  t.mock.method(globalThis,"fetch",(input,init) => {
    const r = new Request(input,init);
    const url = new URL(r.url);
    assert.equal(url.hostname,DATABASE_HOST);
    return database(r,url);
  });
  const a = randomUUID(), b = randomUUID();
  const entry = {name:"Example",url:"https://example.org",keys:[a,a]};
  async function send(channel, token=process.env.MCP_TOKEN) {
    const response = await POST(new Request("https://example.test/api/mcp/import-keys",{
      method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
      body:JSON.stringify({channels:[channel]})
    }));
    const text = await response.text();
    for (const key of [a,b]) assert.equal(text.includes(key),false);
    return [response.status,JSON.parse(text).results?.[0]];
  }
  assert.equal((await send(entry,"invalid"))[0],401);
  for (const url of ["http://example.org","https://user@example.org","https://example.org/?key=x"]) assert.equal((await send({...entry,url}))[0],400);
  assert.equal((await send({...entry,action:"reveal"}))[0],400);
  assert.equal(tables.api_cards.length,0);
  assert.equal((await send(entry))[1].added,1);
  const initial = JSON.stringify(tables);
  assert.equal(initial.includes(a),false);
  assert.equal((await send(entry))[1].added,0);
  assert.equal(JSON.stringify(tables),initial);
  assert.equal((await send({name:"New",url:"https://example.org/v1/",keys:[a,b]}))[1].added,1);
  assert.deepEqual(await listCards(),[{name:"Example",host:"example.org",count:2}]);
  const row = tables.api_cards[0], info = card(row);
  const values = JSON.parse(row.api_key_encrypted);
  assert.deepEqual(info.keys.map(k=>unseal(keyScope(row.id,k.id),values[k.id])),[a,b]);
  assert.equal((await send({...entry,keys:Array.from({length:50},()=>randomUUID())}))[1].status,"capacity");
  assert.equal((await listCards())[0].count,2);
});
