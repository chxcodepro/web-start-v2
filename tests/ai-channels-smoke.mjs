// AI 渠道冒烟测试：用内存数据库跑一遍网页上的渠道设置
// 覆盖新增、列表不泄露密钥、切换生效、留空保留密钥、测试连接、删除、回退到环境变量，以及没执行迁移时的提示
import assert from "node:assert/strict";
import { DATABASE_HOST, createMockDatabase, setupHooks } from "./smoke-support.mjs";

setupHooks();
process.env.AUTH_SECRET = "smoke-auth-secret";
Object.assign(process.env, { AI_BASE_URL: "https://api.openai.com/v1", AI_API_KEY: "sk-env-key", AI_PROVIDER: "", AI_MODEL: "" });

const tables = { ai_channels: [] };
const database = createMockDatabase(tables);
const aiCalls = [];

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === DATABASE_HOST) return database(request, url);
  if (url.hostname === "relay.smoke.test") {
    aiCalls.push({ url: request.url, authorization: request.headers.get("authorization"), body: await request.json() });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: "{\"ok\": true}" } }] });
  }
  return new Response("", { status: 503 });
};

const channels = await import("../src/lib/ai-channels.ts");

// 没有网页渠道时用环境变量
let loaded = await channels.loadAiConfig();
assert.equal(loaded.source, "env");
assert.equal(loaded.config.provider, "openai");

// 新增：第一个渠道自动生效，数据库里只有密文
const firstKey = "sk-first-secret-1234";
await channels.createChannel({ name: "中转一号", provider: "compatible", baseUrl: "https://relay.smoke.test/v1", apiKey: firstKey, model: "qwen-plus" });
const stored = tables.ai_channels[0];
assert.equal(stored.is_active, true);
assert.ok(!stored.api_key_encrypted.includes(firstKey), "数据库里不能有明文密钥");
assert.equal(stored.api_key_hint, "…1234");

let list = await channels.listChannels();
assert.equal(JSON.stringify(list).includes(firstKey), false, "列表接口不能返回密钥");
assert.deepEqual(list.channels[0].resolved, { label: "OpenAI 兼容接口", model: "qwen-plus" });
assert.deepEqual(list.env, { configured: true, label: "OpenAI", model: "gpt-6-luna" });

loaded = await channels.loadAiConfig();
assert.equal(loaded.source, "web");
assert.equal(loaded.channelName, "中转一号");
assert.equal(loaded.config.apiKey, firstKey);
assert.equal(loaded.config.endpoint, "https://relay.smoke.test/v1/chat/completions");

// 第二个渠道不会抢走生效状态；切换后才生效
await channels.createChannel({ name: "DeepSeek 官方", provider: "auto", baseUrl: "https://api.deepseek.com", apiKey: "sk-deepseek-5678" });
assert.equal(tables.ai_channels.filter((row) => row.is_active).length, 1);
const second = tables.ai_channels[1];
await channels.activateChannel(second.id);
assert.deepEqual(tables.ai_channels.map((row) => row.is_active), [false, true]);
assert.equal((await channels.loadAiConfig()).config.provider, "deepseek");

// 编辑时密钥留空表示不改
await channels.updateChannel(stored.id, { name: "中转一号（改）", provider: "compatible", baseUrl: "https://relay.smoke.test/v1", apiKey: "", model: "qwen-max" });
await channels.activateChannel(stored.id);
loaded = await channels.loadAiConfig();
assert.equal(loaded.config.apiKey, firstKey);
assert.equal(loaded.config.model, "qwen-max");

// 测试连接：已保存的渠道不重新输入密钥也能测
const tested = await channels.testChannel({ id: stored.id, name: "x", provider: "compatible", baseUrl: "https://relay.smoke.test/v1", model: "qwen-max" });
assert.equal(tested.ok, true);
assert.equal(aiCalls.at(-1).authorization, `Bearer ${firstKey}`);
assert.equal(aiCalls.at(-1).body.model, "qwen-max");

// 校验：兼容接口必须填模型；地址不对当场报错
await assert.rejects(channels.createChannel({ name: "缺模型", provider: "compatible", baseUrl: "https://relay.smoke.test/v1", apiKey: "sk-x" }), /模型/);
await assert.rejects(channels.createChannel({ name: "坏地址", provider: "auto", baseUrl: "ftp://x", apiKey: "sk-x" }), /http/);
await assert.rejects(channels.createChannel({ name: "没密钥", provider: "auto", baseUrl: "https://api.deepseek.com" }), /密钥/);

// AUTH_SECRET 变了之后旧密钥解不开，给出明确提示而不是乱码
process.env.AUTH_SECRET = "rotated-secret";
loaded = await channels.loadAiConfig();
assert.match(loaded.error, /无法解密/);
process.env.AUTH_SECRET = "smoke-auth-secret";

// 选回环境变量、删除渠道
await channels.activateChannel(null);
assert.equal((await channels.loadAiConfig()).source, "env");
await channels.deleteChannel(second.id);
assert.equal(tables.ai_channels.length, 1);

// 没执行 004 迁移：读配置安静回退到环境变量，设置页给出执行迁移的提示
delete tables.ai_channels;
assert.equal((await channels.loadAiConfig()).source, "env");
await assert.rejects(channels.listChannels(), /004_ai_channels\.sql/);

console.log("AI 渠道冒烟测试通过：新增、切换、保留密钥、测试连接、校验、解密失败、回退环境变量和缺表提示");
