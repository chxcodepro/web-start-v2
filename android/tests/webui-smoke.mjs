import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const out = fileURLToPath(new URL("../../artifacts/tmp/webui/", import.meta.url));
await mkdir(out, {recursive:true});
const browser = await chromium.launch({channel:"chrome", headless:true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));

  const java = spawn(process.env.JAVA_BIN || "java", ["-cp", process.env.PAIRING_CLASSES, "com.chxpro.webstart.clip.PairingTest", "web"], {windowsHide:true});
  const lines = createInterface({input:java.stdout})[Symbol.asyncIterator]();
  const publicKey = (await lines.next()).value;
  await page.addInitScript(key => {
    window.mode = "offline";
    window.calls = [];
    window.ksu = { exec(cmd, options, name) {
      if (!/^sh \/data\/adb\/modules\/webstart_clipboard\/control\.sh (status|prepare|connect [A-Za-z0-9_-]{380,1230}|enable|stop|disconnect)$/.test(cmd)) throw Error("bad command");
      const [, ,action,data] = cmd.split(" ");
      window.calls.push(action);
      if (action === "prepare") return window[name](0, "WS2:key:" + key);
      if (action === "connect") { window.envelope = data; window.mode = "starting"; }
      if (action === "enable") window.mode = "starting";
      if (action === "stop") window.mode = "linked";
      if (action === "disconnect") window.mode = "idle";
      const text = {idle:"",linked:"同步已暂停",starting:"正在连接网站",running:"云端已确认 · 15:23:06",error:"本机通信失败"}[window.mode] || "";
      const host = ["starting","linked","running"].includes(window.mode) ? "copy.example.org|" : "";
      setTimeout(() => window[name](0,"WS2:" + window.mode + ":" + host + (window.detail || text)), 10);
    }};
  }, publicKey);
  await page.goto(new URL("../module/webroot/index.html", import.meta.url).href);
  const wait = async mode => page.waitForSelector('body[data-mode="' + mode + '"] #primary:enabled', {timeout:3500});
  const show = async mode => {
    await page.evaluate(m => { window.mode = m; }, mode);
    await page.click("#refresh");
    await wait(mode);
  };
  await wait("idle");
  assert.equal(await page.inputValue("#site"), "");
  await page.evaluate(() => localStorage.setItem("webstart-clipboard-site", "legacy.example.org"));
  await page.reload(); await wait("idle");
  assert.equal(await page.inputValue("#site"), "");
  assert.equal(await page.evaluate(() => localStorage.getItem("webstart-clipboard-site")), null);
  for (const width of [320, 359, 360, 361, 375, 599, 600, 601, 1440]) {
    await page.setViewportSize({width,height:850});
    await page.screenshot({path:out+"empty-"+width+".png",fullPage:true});
    assert.equal(await page.isVisible("#appearance"),false);
    await page.click("#theme");
    assert.equal(await page.getAttribute("#theme","aria-expanded"),"true");
    for (const style of ["material","ios","fluent","glass"]) {
      await page.click('[data-style="'+style+'"]');
      for (const tone of ["dark","light","auto"]) {
        await page.click('[data-tone="'+tone+'"]');
        assert.equal(await page.getAttribute("html","data-theme"), style);
        assert.equal(await page.getAttribute("html","data-dark"),String(tone === "dark"));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if ([375,1440].includes(width) && tone !== "auto") await page.screenshot({path:out+style+"-"+tone+"-"+width+".png",fullPage:true});
      }
    }
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#appearance"),false);
    await page.click("#theme");
    await page.click("h1");
    assert.equal(await page.isVisible("#appearance"),false);
  }
  await page.reload(); await wait("idle");
  assert.equal(await page.getAttribute("html","data-theme"), "glass");
  await page.emulateMedia({colorScheme:"dark"});
  await page.waitForSelector('html[data-dark="true"]');
  await page.emulateMedia({colorScheme:"light"});
  await page.setViewportSize({width:375,height:850});

  await page.click("#primary");
  await page.waitForSelector("#message:visible");
  assert.match(await page.innerText("#message"),/请填写同步网站/);
  assert.equal(await page.evaluate(() => window.calls.includes("prepare")), false);
  await page.fill("#site","copy.example.org");
  await page.click("#primary");
  assert.match(await page.innerText("#message"),/密码长度/);
  await page.fill("#site","");
  await page.press("#site","Enter");
  await page.reload(); await wait("idle");
  assert.equal(await page.inputValue("#site"),"");
  for (const bad of ["http://other.org", "https://wrong.site@host.org", "https://host.org/other", "host.org;echo", "127.0.0.1"]) {
    await page.fill("#site",bad);
    await page.click("#primary");
    assert.match(await page.innerText("#message"), /域名无效/);
  }
  await page.fill("#site","https://Copy.Example.org/clipboard");
  await page.press("#site","Enter");
  await page.reload(); await wait("idle");
  assert.equal(await page.inputValue("#site"),"copy.example.org");
  await page.fill("#password","测试! '$(exit 1)' 📎");
  await page.press("#password", "Enter");
  await wait("starting");
  java.stdin.end((await page.evaluate(() => window.envelope)) + "\n");
  assert.equal((await lines.next()).value, "OK");
  assert.equal(await page.inputValue("#password"),"");
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("测试")), false);
  await show("running");
  assert.equal(await page.innerText("#active-site"),"copy.example.org");
  assert.equal(await page.isVisible("#site"),false);
  assert.equal(await page.getAttribute("#toggle","aria-checked"), "true");
  assert.match(await page.innerText("#status"), /云端已确认/);
  for (const width of [375, 1440]) {
    await page.setViewportSize({width,height:850});
    await page.click("#theme");
    await page.click('[data-style="material"]');
    await page.click("#theme");
    await page.screenshot({path:out+"confirmed-"+width+".png",fullPage:true});
    await page.click("#toggle"); await wait("linked");
    assert.equal(await page.getAttribute("#toggle","aria-checked"), "false");
    await page.click("#toggle"); await wait("starting");
    await show("running");
    await page.click("#primary"); await wait("idle");
    assert.equal(await page.isVisible("#password"), true);
    await page.screenshot({path:out+"connect-"+width+".png",fullPage:true});
    await show("running");
  }
  await page.evaluate(() => {window.detail = "上传失败 · HTTP 503";});
  await show("running");
  assert.match(await page.innerText("#status"), /503/);
  await page.evaluate(() => {window.detail="";});
  await show("error");
  await page.waitForSelector("#message:visible");
  await show("disabled");
  assert.equal(await page.isDisabled("#toggle"),true);
  assert.equal(await page.locator("details,footer,small,#open").count(),0);
  assert.doesNotMatch(await page.innerText("body"), /助手|APK/);
  const calls = await page.evaluate(() => window.calls);
  for (const action of ["status","prepare","connect","enable","stop","disconnect"]) assert.ok(calls.includes(action));
  assert.deepEqual(errors, []);
  console.log("PASS WebUI: 9 widths, 4 styles, 3 modes, WebCrypto to Java pairing, enable, stop, disconnect, status, errors");
} finally { await browser.close(); }
