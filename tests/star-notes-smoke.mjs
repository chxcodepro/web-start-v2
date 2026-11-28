// Star 备注冒烟测试：内存数据库 + 模拟的 GitHub README 和 AI 接口
// 覆盖：补全时英文简介走翻译、没有简介的读 README、资料太少的跳过且不算剩余、自己写的备注不动；
// 「AI 备注」重新生成会覆盖勾选项目的备注，失败的单独列出，密钥错误时报 fatal
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DATABASE_HOST, createMockDatabase, setupHooks } from "./smoke-support.mjs";

setupHooks();
process.env.GITHUB_TOKEN = "github_smoke";
Object.assign(process.env, { AI_BASE_URL: "https://ai.smoke.test/v1", AI_API_KEY: "sk-smoke", AI_PROVIDER: "compatible", AI_MODEL: "smoke-model" });

const star = (fullName, description, note = null) => ({ id: randomUUID(), github_repo_id: Math.floor(Math.random() * 1e9), full_name: fullName, description, note, language: "TypeScript", topics: [], is_active: true, group_id: null, sort_order: 0 });
const tables = {
  ai_channels: [],
  github_stars: [
    star("acme/english", "A fast bundler"),
    star("acme/no-desc", null),
    star("acme/empty", null),
    star("acme/chinese", "基于 React 的组件库"),
    star("acme/mine", "Something", "我自己写的备注")
  ]
};
const byName = (name) => tables.github_stars.find((row) => row.full_name === name);
const database = createMockDatabase(tables);
const readmes = { "acme/no-desc": "# No Desc\nA CLI that syncs dotfiles across machines.", "acme/mine": "# Mine\nA terminal dashboard for Kubernetes." };
let aiMode = "ok";
const aiPrompts = [];

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === DATABASE_HOST) return database(request, url);
  if (url.hostname === "api.github.com") {
    const repo = url.pathname.match(/^\/repos\/(.+)\/readme$/)?.[1];
    return repo && readmes[repo] ? new Response(readmes[repo]) : new Response("", { status: 404 });
  }
  if (url.hostname === "ai.smoke.test") {
    if (aiMode === "bad-key") return new Response("{}", { status: 401 });
    const body = await request.json();
    const prompt = body.messages.map((message) => message.content).join("\n");
    aiPrompts.push(prompt);
    // 翻译请求按编号返回；单个项目的分析请求返回 note
    const content = prompt.includes("待翻译") || /\n1\./.test(prompt) && prompt.includes("acme/english")
      ? JSON.stringify({ results: [{ n: 1, text: "快速的打包工具" }] })
      : JSON.stringify({ note: prompt.includes("dotfiles") ? "跨机器同步 dotfiles 的 CLI" : "Kubernetes 终端仪表盘" });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  }
  return new Response("", { status: 503 });
};

const notes = await import("../src/lib/star-notes-server.ts");

// 补全：英文简介翻译，没简介的读 README，资料太少的跳过，中文简介和自己写的不动
const filled = await notes.translateStarNotes({ budgetMs: 60_000 });
assert.equal(byName("acme/english").note, "快速的打包工具");
assert.equal(byName("acme/no-desc").note, "跨机器同步 dotfiles 的 CLI");
assert.equal(byName("acme/empty").note, null, "没有 README、简介和 topics 的不调用 AI");
assert.equal(byName("acme/chinese").note, null);
assert.equal(byName("acme/mine").note, "我自己写的备注");
assert.equal(filled.translated, 2);
assert.equal(filled.pending, 0, "资料太少的不算进剩余，前端不会一直等");
assert.deepEqual(Object.keys(filled.notes).sort(), [byName("acme/english").id, byName("acme/no-desc").id].sort());
assert.ok(!aiPrompts.some((prompt) => prompt.includes("acme/empty")));

// 再跑一次：没有需要补的了
const again = await notes.translateStarNotes({ budgetMs: 60_000 });
assert.equal(again.translated, 0);

// 重新生成勾选项目：会覆盖自己写的备注；资料太少的列进 failed；不存在的 id 也列出
const missingId = randomUUID();
const regenerated = await notes.regenerateStarNotes([byName("acme/mine").id, byName("acme/empty").id, missingId]);
assert.equal(byName("acme/mine").note, "Kubernetes 终端仪表盘");
assert.deepEqual(Object.keys(regenerated.notes), [byName("acme/mine").id]);
assert.deepEqual(regenerated.failed.map((item) => item.error).sort(), ["没有找到这个项目", "没有简介、README 和 topics，资料太少"].sort());
assert.equal(regenerated.fatal, undefined);

// 密钥错误：标成 fatal，前端据此停止
aiMode = "bad-key";
const broken = await notes.regenerateStarNotes([byName("acme/no-desc").id]);
assert.match(broken.fatal, /密钥/);
assert.equal(byName("acme/no-desc").note, "跨机器同步 dotfiles 的 CLI", "失败时不改原备注");

console.log("Star 备注冒烟测试通过：翻译、读 README 生成、跳过资料太少的、保留自己写的、批量覆盖和密钥错误");
