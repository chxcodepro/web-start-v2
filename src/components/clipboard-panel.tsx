"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ClipboardCopy, Cloud, CloudDownload, LockKeyhole, Save } from "lucide-react";
import { readPreference, savePreference } from "@/lib/browser-storage";

const STORAGE_KEY = "start-web:clipboard-token";

type ClipboardPayload = {
  content: string;
  updatedAt: string;
  revision: string;
};

function timeLabel(value: string) {
  if (!value) return "尚未保存";
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
}

export function ClipboardPanel() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [revision, setRevision] = useState("");
  const [updatedAt, setUpdatedAt] = useState("");
  const [remoteUpdate, setRemoteUpdate] = useState<ClipboardPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const contentRef = useRef(content);
  const savedContentRef = useRef(savedContent);
  const revisionRef = useRef(revision);
  const pendingRead = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { contentRef.current = content; }, [content]);
  useEffect(() => { savedContentRef.current = savedContent; }, [savedContent]);
  useEffect(() => { revisionRef.current = revision; }, [revision]);

  const applyRemote = useCallback((payload: ClipboardPayload) => {
    contentRef.current = savedContentRef.current = payload.content;
    revisionRef.current = payload.revision;
    setContent(payload.content);
    setSavedContent(payload.content);
    setRevision(payload.revision);
    setUpdatedAt(payload.updatedAt);
    setRemoteUpdate(null);
  }, []);

  const readRemote = useCallback(async (activeToken: string, initial = false) => {
    if (pendingRead.current) return;
    const controller = new AbortController();
    pendingRead.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch("/api/clipboard", {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${activeToken}` },
        cache: "no-store"
      });
      const payload = await response.json() as ClipboardPayload & { error?: string };
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        savePreference(STORAGE_KEY, null);
        setToken(null);
        setMessage(payload.error ?? "请重新输入密码");
        return;
      }
      if (!response.ok || typeof payload.content !== "string" || typeof payload.revision !== "string") throw new Error(payload.error ?? "读取失败");

      if (initial || payload.revision !== revisionRef.current) {
        const dirty = contentRef.current !== savedContentRef.current;
        if (!initial && dirty) setRemoteUpdate(payload);
        else {
          applyRemote(payload);
          if (!initial) setMessage("已同步其他设备的内容");
        }
      }
    } finally {
      window.clearTimeout(timer);
      if (pendingRead.current === controller) pendingRead.current = null;
    }
  }, [applyRemote]);

  useEffect(() => {
    const stored = readPreference(STORAGE_KEY);
    if (!stored) { queueMicrotask(() => setReady(true)); return; }
    queueMicrotask(() => {
      setToken(stored);
      void readRemote(stored, true).catch((error) => setMessage(error instanceof Error ? error.message : "读取失败")).finally(() => setReady(true));
    });
  }, [readRemote]);

  useEffect(() => {
    if (!token || !ready) return;
    const refresh = () => {
      if (document.visibilityState === "visible" && !busy) {
        readRemote(token).catch(() => undefined);
      }
    };
    const poll = window.setInterval(refresh, 1400);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      pendingRead.current?.abort();
      pendingRead.current = null;
    };
  }, [busy, readRemote, ready, token]);

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setMessage("正在打开…");
    const data = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/clipboard/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: String(data.get("password") ?? "") })
      });
      const payload = await response.json().catch(() => ({})) as ClipboardPayload & { token?: string; error?: string };
      if (!response.ok || !payload.token) throw new Error(payload.error ?? "无法打开剪切板");
      const remembered = savePreference(STORAGE_KEY, payload.token);
      setToken(payload.token);
      applyRemote(payload);
      setMessage(remembered ? (payload.updatedAt ? "已同步" : "剪切板已打开") : "浏览器限制存储，仅在本页解锁");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法打开剪切板");
    } finally { setBusy(false); }
  }

  async function save() {
    if (!token) return;
    pendingRead.current?.abort();
    setBusy(true); setMessage("保存中…");
    try {
      const response = await fetch("/api/clipboard", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ content })
      });
      const payload = await response.json() as ClipboardPayload & { error?: string };
      if (!response.ok || typeof payload.content !== "string" || typeof payload.revision !== "string") throw new Error(payload.error ?? "保存失败");
      applyRemote(payload);
      setMessage("已保存并同步");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败");
    } finally { setBusy(false); }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(content); setMessage("已复制"); }
    catch {
      editor.current?.select();
      try { if (document.execCommand("copy")) { setMessage("已复制"); return; } } catch {}
      setMessage("内容已选中，请手动复制");
    }
  }

  function lock() {
    pendingRead.current?.abort();
    const cleared = savePreference(STORAGE_KEY, null);
    setToken(null); setContent(""); setSavedContent(""); setRevision(""); setUpdatedAt(""); setRemoteUpdate(null);
    setMessage(cleared ? "" : "本页已锁定，浏览器限制清除本地凭证");
  }

  if (!ready) return <main className="page-shell clipboard-page"><section className="clipboard-card glass clipboard-loading"><Cloud className="spin" aria-hidden="true" /><span>正在同步剪切板…</span></section></main>;

  if (!token) return <main className="page-shell clipboard-page">
    <section className="clipboard-unlock glass">
      <span className="clipboard-icon"><LockKeyhole aria-hidden="true" /></span>
      <h1>打开剪切板</h1>
      <form onSubmit={unlock}>
        <label htmlFor="clipboard-password">剪切板密码</label>
        <div className="clipboard-password-row"><input id="clipboard-password" name="password" type="password" minLength={6} maxLength={128} required autoFocus autoComplete="current-password" placeholder="至少 6 个字符" /><button type="submit" disabled={busy}>{busy ? "打开中…" : "打开"}</button></div>
      </form>
      {message && <p className="clipboard-message error" role="status">{message}</p>}
    </section>
  </main>;

  const dirty = content !== savedContent;
  return <main className="page-shell clipboard-page">
    <section className="clipboard-card glass">
      <header className="clipboard-heading">
        <div><span className="clipboard-kicker"><Cloud size={14} aria-hidden="true" />实时同步</span><h1>剪切板</h1><p>{dirty ? "有尚未保存的更改" : `上次保存 ${timeLabel(updatedAt)}`}</p></div>
        <button type="button" className="clipboard-lock" disabled={busy} onClick={lock}><LockKeyhole size={17} aria-hidden="true" />锁定</button>
      </header>

      {remoteUpdate && <div className="clipboard-remote" role="status"><CloudDownload size={18} aria-hidden="true" /><span>另一台设备保存了新内容</span><button type="button" onClick={() => applyRemote(remoteUpdate)}>载入新内容</button></div>}

      <label className="clipboard-editor"><span className="sr-only">剪切板内容</span><textarea ref={editor} readOnly={busy} value={content} maxLength={100_000} spellCheck="false" placeholder="在这里粘贴或输入内容…" onChange={(event) => { contentRef.current = event.target.value; setContent(event.target.value); }} /></label>

      <footer className="clipboard-actions">
        <span className="clipboard-status" role="status">{message || `${content.length.toLocaleString("zh-CN")} / 100,000`}</span>
        <button type="button" className="clipboard-copy" onClick={() => void copy()}><ClipboardCopy size={17} aria-hidden="true" />复制</button>
        <button type="button" className="clipboard-save" disabled={busy || !dirty} onClick={() => void save()}>{dirty ? <Save size={17} aria-hidden="true" /> : <Check size={17} aria-hidden="true" />}{busy ? "保存中…" : dirty ? "保存并同步" : "已保存"}</button>
      </footer>
    </section>
  </main>;
}
