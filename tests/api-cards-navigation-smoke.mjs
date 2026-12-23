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
  await other.getByRole("button", { name: "退出登录" }).click();
  await other.waitForURL(base + "/");
  await page.getByText("已退出登录").waitFor();
  assert.equal(await page.locator("article").count(), 0);
  console.log("PASS API card navigation, visibility, background refresh, reload and session expiry");
} finally {
  await browser?.close();
  next.kill();
  server.closeAllConnections();
  server.close();
}
