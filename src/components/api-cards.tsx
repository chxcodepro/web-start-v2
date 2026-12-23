"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Eye, EyeOff, KeyRound, Link2, LoaderCircle, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { ManageDialog } from "@/components/manage-dialog";
import styles from "./api-cards.module.css";

type Card = { id: string; name: string; url: string };
const login = "/login?next=/apis";

async function request<T>(method: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/manage/api-cards", {
    method, signal, cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 401) window.location.replace(login);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "操作失败");
  return result;
}

function errorMessage(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : "连接失败，请稍后重试";
}

export function ApiCards() {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Card | "new" | null>(null);
  const close = useCallback(() => setEditing(null), []);

  useEffect(() => {
    let controller: AbortController | undefined;
    function load() {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      request<{ cards: Card[] }>("GET", undefined, current.signal)
        .then(result => { if (!current.signal.aborted) { setCards(result.cards); setError(""); } })
        .catch(error => {
          if (!current.signal.aborted) {
            close();
            setError(errorMessage(error));
          }
        });
    }
    function lock() {
      controller?.abort();
      setCards(null);
    }
    function onVisibility() {
      if (document.hidden) lock();
      else load();
    }
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("next-auth") : null;
    if (channel) channel.onmessage = ({ data }) => {
      if (data?.data?.trigger === "signout") {
        lock();
        close();
        setQuery("");
        setError("已退出登录");
      }
    };
    load();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", lock);
    return () => {
      controller?.abort();
      channel?.close();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", lock);
    };
  }, [close]);

  const term = query.trim().toLowerCase();
  const matches = cards?.filter(card => !term || card.name.toLowerCase().includes(term) || card.url.toLowerCase().includes(term));
  function saved(id: string, card?: Card) {
    setCards(current => {
      if (!current) return null;
      if (!card) return current.filter(item => item.id !== id);
      return editing === "new" ? [card, ...current] : current.map(item => item.id === id ? card : item);
    });
    if (card) setQuery("");
    close();
  }

  return <main className={`page-shell ${styles.page}`}>
    <div className={styles.toolbar}>
      <h1>API 管理{cards && <span>{cards.length}</span>}</h1>
      {cards && cards.length > 0 && <>
        <label className={`glass ${styles.search}`}>
          <Search size={18} aria-hidden="true" />
          <input type="search" aria-label="搜索 API" placeholder="搜索名称或地址" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <button className={styles.add} onClick={() => setEditing("new")}><Plus size={18} />添加 API</button>
      </>}
    </div>
    {error ? <div className={`glass ${styles.empty}`} role="alert">{error}<button className={styles.add} onClick={() => window.location.reload()}>重试</button></div>
      : !cards ? <div className={styles.empty}><LoaderCircle className="spin" aria-label="正在读取" /></div>
      : cards.length === 0 ? <div className={`glass ${styles.empty}`}>
        <KeyRound size={34} aria-hidden="true" />暂无 API
        <button className={styles.add} onClick={() => setEditing("new")}><Plus size={18} />添加 API</button>
      </div>
      : !matches?.length ? <div className={styles.empty} role="status">没有匹配的 API</div>
      : <div className={styles.grid}>{matches.map(card =>
        <ApiCard key={card.id} card={card} onEdit={() => setEditing(card)} />
      )}</div>}
    {editing && <div hidden={!cards}>
      <CardDialog card={editing === "new" ? null : editing} onClose={close} onSave={saved} />
    </div>}
  </main>;
}

function ApiCard({ card, onEdit }: { card: Card; onEdit: () => void }) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"show" | "copy" | null>(null);
  const [copied, setCopied] = useState<"url" | "key" | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(() => setSecret(""), 30000);
    return () => clearTimeout(timer);
  }, [secret]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function act(action: "url" | "copy" | "show") {
    setError("");
    if (action === "show" && secret) { setSecret(""); return; }
    try {
      let value = card.url;
      if (action !== "url") {
        const controller = new AbortController();
        pending.current = controller;
        setBusy(action);
        const result = await request<{ apiKey: string }>("POST", { action: "reveal", id: card.id }, controller.signal);
        if (controller.signal.aborted || document.hidden) return;
        value = result.apiKey;
        if (action === "show") { setSecret(value); return; }
      }
      try {
        await navigator.clipboard.writeText(value);
        setCopied(action === "url" ? "url" : "key");
      } catch { setError("复制失败，请手动选择并复制"); }
    } catch (error) {
      if (!pending.current?.signal.aborted) setError(errorMessage(error));
    } finally {
      if (action !== "url") setBusy(null);
    }
  }

  const toggle = secret ? "隐藏 API Key" : "查看 API Key";
  return <article className={`glass ${styles.card}`} aria-label={card.name}>
    <header>
      <span className={styles.initial} data-tint={card.name.codePointAt(0)! % 5} aria-hidden="true">{Array.from(card.name)[0].toUpperCase()}</span>
      <h2 title={card.name}>{card.name}</h2>
      <button title="编辑" aria-label={`编辑 ${card.name}`} disabled={!!busy} onClick={() => { setSecret(""); onEdit(); }}><Pencil size={16} /></button>
    </header>
    <div className={styles.row}>
      <Link2 size={16} aria-label="API 地址" />
      <code title={card.url}>{card.url.split(/(?<=[/.?&=-])/).map((part, index) =>
        <span key={index}>{part}<wbr /></span>
      )}</code>
      <button title="复制地址" aria-label="复制地址" onClick={() => void act("url")}>{copied === "url" ? <Check size={17} /> : <Copy size={16} />}</button>
    </div>
    <div className={styles.row}>
      <KeyRound size={16} aria-label="API Key" />
      <code className={secret ? styles.visible : styles.mask}>{secret || "••••••••••••"}</code>
      <button title={toggle} aria-label={toggle} disabled={!!busy} onClick={() => void act("show")}>
        {busy === "show" ? <LoaderCircle className="spin" size={17} /> : secret ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
      <button title="复制 API Key" aria-label="复制 API Key" disabled={!!busy} onClick={() => void act("copy")}>
        {busy === "copy" ? <LoaderCircle className="spin" size={16} /> : copied === "key" ? <Check size={17} /> : <Copy size={16} />}
      </button>
    </div>
    <span className="sr-only" role="status">{copied && (copied === "url" ? "地址已复制" : "API Key 已复制")}</span>
    {error && <p className="dialog-message" role="alert">{error}</p>}
  </article>;
}

function CardDialog({ card, onClose, onSave }: {
  card: Card | null; onClose: () => void; onSave: (id: string, card?: Card) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const apiKey = String(form.get("apiKey")).trim();
    setBusy(true);
    setError("");
    try {
      const result = await request<{ card: Card }>(card ? "PATCH" : "POST", {
        ...(card ? { id: card.id } : { action: "create" }),
        name: form.get("name"), url: form.get("url"), apiKey: apiKey || undefined
      });
      onSave(result.card.id, result.card);
    } catch (error) { setError(errorMessage(error)); setBusy(false); }
  }

  async function remove() {
    if (!card || !window.confirm(`确定删除「${card.name}」及其 API Key？`)) return;
    setBusy(true);
    try {
      await request("DELETE", { id: card.id });
      onSave(card.id);
    } catch (error) { setError(errorMessage(error)); setBusy(false); }
  }

  return <ManageDialog open title={card ? "编辑 API" : "添加 API"} onClose={close} icon={<KeyRound size={21} />} className={styles.dialog}>
    <form className="dialog-form" method="post" autoComplete="off" onSubmit={submit}>
      <label>API 名称<input name="name" required maxLength={80} defaultValue={card?.name} placeholder="例如 OpenAI" /></label>
      <label>API 地址<input name="url" type="url" required maxLength={2048} spellCheck={false} defaultValue={card?.url} placeholder="https://api.example.com/v1" /></label>
      <label>API Key<input name="apiKey" type="password" autoComplete="new-password" required={!card} maxLength={8192} placeholder={card ? "留空保留原密钥" : "输入 API Key"} /></label>
      {error && <p className="dialog-message" role="alert">{error}</p>}
      <div className="dialog-actions split">
        {card && <button className={styles.remove} type="button" disabled={busy} onClick={remove}><Trash2 size={16} />删除</button>}
        <span />
        <button className={styles.cancel} type="button" disabled={busy} onClick={close}>取消</button>
        <button className={styles.add} type="submit" disabled={busy}>{busy ? "处理中…" : "保存"}</button>
      </div>
    </form>
  </ManageDialog>;
}
