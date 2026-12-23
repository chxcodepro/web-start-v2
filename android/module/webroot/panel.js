(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const button = byId("primary");
  const toggle = byId("toggle");
  const password = byId("password");
  const site = byId("site");
  // 旧版可能自动保存过预填地址。升级后由用户重新选择，避免向默认站点发送数据。
  const savedSite = "webstart-clipboard-site-v2";
  function hostname(raw) {
    if (!raw.trim()) throw Error("请填写同步网站");
    const value = raw.trim().replace(/^https:\/\//i, "").replace(/\/(?:clipboard\/?)?$/, "").replace(/:443$/, "");
    if (!value || /[\s\\/:@?#%]/.test(value)) throw Error("同步域名无效");
    let name;
    try { name = new URL("https://" + value).hostname; }
    catch { throw Error("同步域名无效"); }
    if (name.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name))
      throw Error("同步域名无效");
    return name;
  }
  function rememberSite() {
    site.value = hostname(site.value);
    try { localStorage.setItem(savedSite, site.value); } catch {}
  }
  try {
    localStorage.removeItem("webstart-clipboard-site");
    const saved = localStorage.getItem(savedSite);
    if (saved) site.value = hostname(saved);
  } catch {}
  site.onchange = () => {
    try {
      if (site.value.trim()) rememberSite();
      else localStorage.removeItem(savedSite);
    } catch {}
  };
  site.onkeydown = event => { if (event.key === "Enter") site.blur(); };
  const message = byId("message");
  const actions = {
    idle: ["未连接", "连接并开启自动同步", "connect"],
    linked: ["已连接 · 未同步", "断开连接", "disconnect"],
    starting: ["正在连接", "取消", "disconnect"],
    running: ["同步中", "断开连接", "disconnect"],
    disabled: ["模块未启用", "重新检查", "status"],
    error: ["状态不可用", "重新检查", "status"],
    outside: ["未连接模块管理器", "重新检查", "status"]
  };
  const appearance = document.querySelectorAll("button[data-style],button[data-tone]");
  const theme = byId("theme");
  const panel = byId("appearance");
  function showThemes(open) {
    panel.hidden = !open;
    theme.setAttribute("aria-expanded", String(open));
  }
  theme.onclick = () => showThemes(panel.hidden);
  function closeOutside(event) {
    if (!panel.hidden && !panel.contains(event.target) && !theme.contains(event.target)) showThemes(false);
  }
  document.addEventListener("click", closeOutside);
  document.addEventListener("focusin", closeOutside);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) { showThemes(false); theme.focus(); }
  });
  const appearanceKey = "webstart-clipboard-appearance";
  const intervals = { starting: 900, running: 3000, linked: 8000 };
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  let style = "material";
  let tone = "auto";
  let mode = "outside";
  let busy = false;
  let counter = 0;
  let poll;

  try {
    const saved = JSON.parse(localStorage.getItem(appearanceKey) || "{}");
    for (const {dataset} of appearance) {
      if (dataset.style && dataset.style === saved.style) style = saved.style;
      if (dataset.tone && dataset.tone === saved.tone) tone = saved.tone;
    }
  } catch {}
  function applyAppearance() {
    document.documentElement.dataset.theme = style;
    document.documentElement.dataset.dark = String(tone === "dark" || (tone === "auto" && system.matches));
    for (const item of appearance) {
      item.setAttribute("aria-pressed",String(item.dataset.style === style || item.dataset.tone === tone));
    }
  }
  for (const item of appearance) {
    item.onclick = () => {
      style = item.dataset.style || style;
      tone = item.dataset.tone || tone;
      applyAppearance();
      try { localStorage.setItem(appearanceKey, JSON.stringify({style, tone})); } catch {}
    };
  }
  if (system.addEventListener) system.addEventListener("change", applyAppearance);
  else system.addListener(applyAppearance);
  applyAppearance();


  function render(next, detail = "") {
    mode = next;
    const active = Boolean(intervals[mode]);
    if (active && detail.includes("|")) {
      const split = detail.indexOf("|");
      site.value = hostname(detail.slice(0, split));
      detail = detail.slice(split + 1);
    }
    byId("site-field").hidden = active;
    byId("active-site").hidden = !active;
    byId("active-site").textContent = active ? site.value : "";
    site.disabled = mode !== "idle";
    document.body.dataset.mode = mode;
    const [title, action] = actions[mode];
    byId("title").textContent = title;
    button.textContent = action;
    const status = byId("status");
    if (status.textContent !== detail) status.textContent = detail;
    status.hidden = !detail || detail === title;
    password.hidden = mode !== "idle";
    if (password.hidden) password.value = "";
    password.disabled = false;
    toggle.setAttribute("aria-checked", String(mode === "running"));
    toggle.disabled = !["running", "linked"].includes(mode);
    button.disabled = false;
  }

  function run(command, data = "") {
    if (!["status","prepare","connect","enable","stop","disconnect"].includes(command)
        || (command === "connect" ? !/^[A-Za-z0-9_-]{380,1230}$/.test(data) : data !== "")) throw Error("无效操作");
    return new Promise((resolve, reject) => {
      const name = "webstart_" + Date.now() + "_" + (++counter);
      const clear = () => { clearTimeout(timer); delete window[name]; };
      const timer = setTimeout(() => {
        clear();
        reject(Error("管理器响应超时"));
      }, command === "prepare" ? 45000 : 12000);
      window[name] = (code, output) => {
        clear();
        const match = String(output || "").match(/WS2:(key|idle|offline|linked|starting|running|disabled|error):([^\r\n]*)/);
        if (match && match[1] === "error") reject(Error(match[2]));
        else if (Number(code) !== 0 || !match) reject(Error("模块通信失败"));
        else if (match[1] === "offline") resolve(["idle", command === "disconnect" ? "已断开连接" : mode === "running" || command === "connect" ? "同步进程已退出" : ""]);
        else resolve([match[1], match[2]]);
      };
      try {
        window.ksu.exec("sh /data/adb/modules/webstart_clipboard/control.sh " + command + (data ? " " + data : ""), "{}", name);
      } catch {
        clear();
        reject(Error("管理器接口不可用"));
      }
    });
  }

  async function seal(key, value) {
    const bytes = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    const rsa = await crypto.subtle.importKey("spki", bytes, {name:"RSA-OAEP", hash:"SHA-256"}, false, ["encrypt"]);
    const aes = await crypto.subtle.generateKey({name:"AES-GCM", length:256}, true, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await crypto.subtle.encrypt({name:"RSA-OAEP"}, rsa, await crypto.subtle.exportKey("raw", aes));
    const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM", iv}, aes, new TextEncoder().encode(value));
    return btoa(String.fromCharCode(...new Uint8Array(wrapped), ...iv, ...new Uint8Array(ciphertext)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function execute(command, background = false) {
    if (busy || (background && document.hidden)) return;
    clearTimeout(poll);
    if (!window.ksu || typeof window.ksu.exec !== "function") { render("outside"); return; }
    busy = true;
    if (!background) {
      message.hidden = true;
      site.disabled = password.disabled = button.disabled = toggle.disabled = true;
      button.textContent = command === "status" ? "检查中…" : "处理中…";
    }
    try {
      let data = "";
      if (command === "connect") {
        rememberSite();
        const host = site.value;
        const value = password.value.trim();
        if (value.length < 6 || value.length > 128) throw Error("密码长度应为 6 至 128 位");
        password.value = "";
        if (!window.crypto || !crypto.subtle) throw Error("当前 WebView 不支持安全配对");
        const [type, key] = await run("prepare");
        if (type !== "key") throw Error("无法建立本机连接");
        try { data = await seal(key, host + "\n" + value); }
        catch { throw Error("安全配对失败"); }
      }
      const [state, detail] = await run(command, data);
      if (!actions[state]) throw Error("无效状态");
      render(state, detail);
      message.hidden = true;
    } catch (error) {
      render(command === "connect" ? "idle" : "error");
      message.textContent = error.message;
      message.hidden = false;
    } finally {
      busy = false;
      if (!document.hidden && intervals[mode]) {
        poll = setTimeout(() => execute("status", true), intervals[mode]);
      }
    }
  }
  button.onclick = () => execute(actions[mode][2]);
  password.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing && mode === "idle") execute("connect");
  };
  toggle.onclick = () => execute(mode === "running" ? "stop" : "enable");
  byId("refresh").onclick = () => execute("status");
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(poll);
    else execute("status", true);
  });
  window.addEventListener("focus", () => execute("status", true));
  execute("status");
})();
