// Run against a production build with GitHub auth configured and demo data.
// Use a local fixture only. Never send test credentials to a live site.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const puppeteer = createRequire(import.meta.url)(process.env.PUPPETEER_MODULE || "puppeteer-core");
const base = "http://127.0.0.1:" + Number(process.env.SMOKE_PORT || 3231);
const out = resolve("artifacts/tmp", "compat-" + (process.env.BROWSER_LABEL || "chrome"));
await mkdir(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: resolve(process.env.CHROME_BIN), headless: true,
  args: ["--disable-background-networking", "--no-first-run"]
});
try {
  console.log(await browser.version());
  let record = { content: "电脑内容", revision: "a", updatedAt: new Date().toISOString() };
  const failures = [];
  async function open(path) {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", err => { failures.push(err.message); console.error(path, err.message); });
    await page.evaluateOnNewDocument(() => {
      for (const key of ["timeout", "any"]) Object.defineProperty(AbortSignal, key, {value: undefined});
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Blocked", "SecurityError"); } });
      Object.defineProperty(window, "BroadcastChannel", { value: class {
        constructor() { throw new DOMException("Blocked", "SecurityError"); }
      } });
      Object.defineProperty(navigator, "clipboard", { value: undefined });
    });
    await page.setRequestInterception(true);
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.origin !== base) return request.abort();
      if (!url.pathname.startsWith("/api/")) return request.continue();
      let result = {};
      if (url.pathname === "/api/clipboard/unlock") result = { ...record, token: "test-only" };
      if (url.pathname === "/api/clipboard") {
        if (request.headers().authorization !== "Bearer test-only") return request.respond({status:401, body:"{}"});
        if (request.method() === "PUT") record = { ...record, ...JSON.parse(request.postData()), revision:"saved" };
        result = record;
      }
      if (url.pathname === "/api/background") {
        return request.respond({ contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
      }
      return request.respond({ contentType:"application/json", body:JSON.stringify(result) });
    });
    await page.goto(base + path, {waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => document.querySelector(".login-dock:not(.is-pending)") || document.body.innerText.includes("Reload"));
    assert.equal(await page.evaluate(() => document.body.innerText.includes("Reload")), false, failures.join("\n"));
    await page.waitForSelector("button.login-dock:not(.is-pending)");
    await page.waitForFunction(() => document.body.style.getPropertyValue("--background-image").includes("blob:"));
    return page;
  }
  const widths = [1440, 375, 360, 361, 540, 541, 719, 720, 800, 801, 965, 966, 1100, 1101, 1449, 1450];
  async function layout(page, name, grid) {
    for (const width of widths) {
      await page.setViewport({width, height:900});
      await page.waitForFunction(w => innerWidth === w, {}, width);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const state = await page.evaluate(selector => {
        const box = document.querySelector("main").getBoundingClientRect();
        const el = document.querySelector(selector);
        return {
          width: document.documentElement.scrollWidth, left: box.left, right: box.right,
          sr: document.querySelector(".sr-only")?.getBoundingClientRect().width,
          columns: el ? getComputedStyle(el).gridTemplateColumns.replace(/minmax\([^)]+\)/g, "track").split(" ").length : 0
        };
      }, grid);
      assert.ok(state.width <= width && state.left >= 0 && state.right <= width, JSON.stringify({width, state}));
      if (state.sr) assert.ok(state.sr <= 1, JSON.stringify(state));
      const count = name === "stars"
        ? width <= 540 ? 1 : width < 720 ? 2 : width < 966 ? 3 : width <= 1100 ? 4 : 5
        : width <= 360 ? 1 : width <= 540 ? 2 : width <= 800 ? 3 : width <= 1100 ? 5 : 7;
      if (grid) assert.equal(state.columns, count, JSON.stringify({name, width, state}));
      if (width === 1440 || width === 375) await page.screenshot({path:resolve(out, name + "-" + width + ".png")});
    }
  }
  const home = await open("/");
  await home.waitForSelector(".bookmark-card .collection-card-link", {visible:true});
  await layout(home, "home", ".editable-section .bookmark-grid");
  await home.setViewport({width:1440, height:900});
  const longTitle = await home.evaluateHandle(() => Array.from(document.querySelectorAll(".card-title"))
    .find(el => el.scrollWidth > el.clientWidth));
  assert.ok(longTitle.asElement());
  await longTitle.asElement().hover();
  await home.waitForSelector(".card-title.is-overflowing");
  await home.mouse.move(500, 1);
  await home.waitForSelector(".card-title.is-overflowing", {hidden:true});
  await home.click('[data-engine="google"][role="radio"]');
  await home.waitForSelector('[data-engine="google"][aria-checked="true"]');
  await home.type("#search-query", "GitHub");
  await home.waitForSelector(".suggestion-item");
  await home.keyboard.press("Escape");
  await home.setViewport({ width:375, height:850 });
  await home.click(".group-sidebar nav a");
  await home.waitForFunction(() => location.hash.startsWith("#group-"));
  await home.close();
  const stars = await open("/stars");
  await stars.waitForSelector(".star-card .collection-card-link", {visible:true});
  await layout(stars, "stars", ".editable-section .star-grid");
  await stars.type(".star-search input", "lucide");
  await stars.waitForFunction(() => document.querySelectorAll(".star-card").length === 1);
  await stars.select(".star-sort select", "updated-desc");
  await stars.close();
  const clip = await open("/clipboard");
  await clip.waitForSelector("#clipboard-password");
  await layout(clip, "unlock");
  await clip.setViewport({width:375,height:850});
  await clip.type("#clipboard-password", "fixture-only");
  await clip.click(".clipboard-password-row button");
  await clip.waitForSelector("textarea");
  await layout(clip, "clipboard");
  const shows = value => clip.waitForFunction(text => document.querySelector("textarea").value === text, {}, value);
  record = { ...record, revision: "b", content: "手机复制 📎" };
  await shows(record.content);
  await clip.type("textarea", "草稿");
  const draft = await clip.$eval("textarea", e => e.value);
  record = { ...record, revision: "c", content: "手机再次复制" };
  await clip.waitForSelector(".clipboard-remote button");
  assert.equal(await clip.$eval("textarea", e => e.value), draft);
  await clip.click(".clipboard-remote button");
  await shows(record.content);
  await clip.click(".clipboard-copy");
  await clip.waitForFunction(() => /已复制|已选中/.test(document.body.innerText));
  await clip.type("textarea", "abc");
  await clip.click(".clipboard-save");
  await clip.waitForFunction(() => document.body.innerText.includes("已保存并同步"));
  assert.ok(record.content.includes("abc"));
  await clip.click(".clipboard-lock");
  await clip.waitForSelector("#clipboard-password");
  assert.deepEqual(failures, []);
  console.log("PASS", widths.length, "viewports; search, groups, Star, clipboard and draft protection");
} finally { await browser.close(); }
