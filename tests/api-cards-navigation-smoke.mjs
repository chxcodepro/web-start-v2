// Run after npm run build with Playwright and Chrome available.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { encode } from "next-auth/jwt";
import { createMockDatabase } from "./smoke-support.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const db = createMockDatabase({ api_cards: [], groups: [], bookmarks: [], github_stars: [] });
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url, "http://127.0.0.1");
  const result = await db(new Request(url, { method: req.method, headers: req.headers, body: body || undefined }), url);
  res.writeHead(result.status, Object.fromEntries(result.headers));
  res.end(await result.text());
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const port = process.env.SMOKE_PORT || "3247";
const base = `http://localhost:${port}`;
const api = base + "/api/manage/api-cards";
const secret = randomUUID();
const login = "fixture-owner";
const next = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", port], {
  windowsHide: true, stdio: "inherit",
  env: {
    ...process.env, AUTH_SECRET: secret, AUTH_TRUST_HOST: "true", AUTH_URL: base, NEXTAUTH_URL: base,
    AUTH_GITHUB_ID: "fixture", AUTH_GITHUB_SECRET: "fixture", GITHUB_OWNER_LOGIN: login,
    SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test"
  }
});

let browser;
try {
  for (let i = 0; i < 40; i++) {
    if (next.exitCode !== null) throw new Error("Next.js failed to start");
    try { await fetch(base + "/api/auth/session"); break; } catch { await delay(250); }
  }
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: "chrome" });
  const context = await browser.newContext();
  const name = "authjs.session-token";
  const value = await encode({ token: { login, sub: "1", name: "Test" }, secret, salt: name });
  await context.addCookies([{ name, value, url: base, httpOnly: true }]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== base || url.pathname === "/api/background") return route.abort();
    return route.continue();
  });
  const create = async name => {
    const data = { action: "create", name, url: "https://fixture.example/v1", apiKey: "fixture-key" };
    assert.equal((await context.request.post(api, { data })).status(), 200);
  };
  await create("Fixture A");
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.install();
  const visibility = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  let reads = 0;
  page.on("request", request => {
    if (request.method() === "GET" && request.url() === api) reads++;
  });
  const card = page.getByRole("article", { name: "Fixture A" });
  const search = page.getByRole("searchbox", { name: "搜索 API" });
  await page.goto(base + "/apis");
  await card.waitFor();
  await search.fill("fixture");
  await card.getByRole("button", { name: "查看 API Key" }).click();
  await page.getByText("fixture-key").waitFor();
  await visibility(true);
  await page.getByText("fixture-key").waitFor({ state: "detached" });
  assert.ok(await card.isVisible());
  const checked = page.waitForResponse(base + "/api/auth/session");
  await visibility(false);
  await checked;
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 850 });
    await card.getByRole("button", { name: "查看 API Key" }).click();
    await page.getByText("fixture-key").waitFor();
    await page.locator('nav a[href="/"]').click();
    await page.waitForURL(base + "/");
    await page.locator('nav a[href="/apis"]').click();
    await card.waitFor();
    assert.equal(await search.inputValue(), "fixture");
    assert.equal(await page.getByText("fixture-key").count(), 0);
    assert.equal(await page.locator('[aria-label="正在读取"]').count(), 0);
    assert.equal(reads, 1);
  }
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  assert.doesNotMatch(stored, /fixture/i);

  // Hold the stale response to check that the current list stays usable.
  await create("Fixture B");
  const gate = Promise.withResolvers();
  await page.route(api, async route => { await gate.promise; await route.continue(); }, { times: 1 });
  await visibility(true);
  await page.clock.fastForward(61_000);
  const refreshing = page.waitForRequest(api);
  await visibility(false);
  await refreshing;
  assert.ok(await card.isVisible());
  assert.equal(await search.inputValue(), "fixture");
  gate.resolve();
  await page.getByRole("article", { name: "Fixture B" }).waitFor();
  assert.equal(reads, 2);
  await page.reload();
  await card.waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(reads, 3);

  await visibility(true);
  await context.clearCookies();
  await visibility(false);
  await page.waitForURL(base + "/login?next=/apis");
  assert.equal(await page.locator("article").count(), 0);
  assert.equal((await context.request.get(api)).status(), 401);

  await context.addCookies([{ name, value, url: base, httpOnly: true }]);
  await page.goto(base + "/apis");
  await card.waitFor();
  const other = await context.newPage();
  await other.goto(base + "/apis");
  await other.getByRole("button", { name: "编辑 Fixture A" }).click();
  await other.locator('[name="name"]').fill("Updated A");
  await other.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("article", { name: "Updated A" }).waitFor();
  await page.bringToFront();

  const button = name => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const multi = page.getByRole("article", { name: "Multi" });
  const key = name => multi.getByRole("group", { name, exact: true });
  const shot = async name => {
    if (process.env.SMOKE_SHOTS) await page.screenshot({ path: `${process.env.SMOKE_SHOTS}/${name}.png`, animations: "disabled" });
  };
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.copied = value; } } });
  });
  await button("添加 API").click();
  await dialog.locator('[name="name"]').fill("Multi");
  await dialog.locator('[name="url"]').fill("https://fixture.example/v1");
  const batch = dialog.locator('textarea[name="apiKey"]');
  const paste = text => batch.evaluate((field, content) => {
    field.focus();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", content);
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  assert.equal(await dialog.locator('[name="keyLabel"]').count(), 0);
  assert.equal(await batch.count(), 1);
  await paste(" fake-secret-0 \r\n\r\nfake-secret-1\rfake-secret-0");
  await paste("fake-secret-1\nfake-secret-2  \n");
  assert.equal(await batch.inputValue(), "fake-secret-0\nfake-secret-1\nfake-secret-2");
  await dialog.getByText("3 个 · 已去重 1 个").waitFor();
  const widths = [1440, 1101, 1100, 1001, 1000, 801, 800, 681, 680, 541, 540, 375, 361, 360, 320];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if ([375, 1440].includes(width)) await shot(`multi-form-${width}`);
  }
  await button("保存").click();
  await multi.waitFor();
  assert.equal(await key("密钥 3").count(), 0);
  await button("展开另外 1 个密钥").click();
  await key("密钥 3").getByRole("button", { name: "查看 API Key" }).click();
  await key("密钥 3").getByText("fake-secret-2").waitFor();
  await key("密钥 2").getByRole("button", { name: "复制 API Key" }).click();
  await page.waitForFunction(() => window.copied === "fake-secret-1");
  assert.doesNotMatch(await multi.innerText(), /fake-secret/);
  for (const width of widths.toReversed()) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await multi.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if ([375, 1440].includes(width)) await shot(`multi-cards-${width}`);
  }
  await button("收起密钥").click();
  await button("编辑 Multi").click();
  assert.equal(await batch.inputValue(), "");
  await button("移除密钥 2").click();
  await button("恢复密钥 2").click();
  await button("移除密钥 2").click();
  await button("移除密钥 3").click();
  await page.setViewportSize({ width: 375, height: 812 });
  await shot("batch-edit-375");
  await paste("fake-secret-0\nreplacement-key\nreplacement-key");
  await button("保存").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await multi.getByRole("group").count(), 2);
  assert.equal(await multi.getByRole("button", { name: /展开另外/ }).count(), 0);
  await key("密钥 1").getByRole("button", { name: "查看 API Key" }).click();
  await key("密钥 1").getByText("fake-secret-0").waitFor();
  await key("密钥 2").getByRole("button", { name: "查看 API Key" }).click();
  await key("密钥 2").getByText("replacement-key").waitFor();
  assert.equal(await key("密钥 1").getByText("fake-secret-0").count(), 0);
  await visibility(true);
  await page.getByText("replacement-key").waitFor({ state: "detached" });
  await visibility(false);
  await other.getByRole("button", { name: "退出登录" }).click();
  await other.waitForURL(base + "/");
  await page.getByText("已退出登录").waitFor();
  assert.equal(await page.locator("article").count(), 0);
  console.log("PASS API card navigation, session expiry, multiple keys, responsive layout and cross-tab signout");
} finally {
  await browser?.close();
  next.kill();
  server.closeAllConnections();
  server.close();
}
