"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ChevronDown, ChevronUp, Copy, Eye, EyeOff, KeyRound, Link2, LoaderCircle, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { ManageDialog } from "@/components/manage-dialog";
import { errorMessage, useApiCards, type Card } from "@/components/api-card-cache";
import styles from "./api-cards.module.css";

export function ApiCards() {
  const { cards, error, query, setQuery, load, resume, saved } = useApiCards();
  const [editing, setEditing] = useState<Card | "new" | null>(null);
  const close = useCallback(() => setEditing(null), []);

  useEffect(() => {
    function onVisibility() {
      if (!document.hidden) resume();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) load();
    }
    load();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [load, resume]);

  const term = query.trim().toLowerCase();
  const matches = cards?.filter(card => !term || card.name.toLowerCase().includes(term) || card.url.toLowerCase().includes(term));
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
    {error && !cards ? <div className={`glass ${styles.empty}`} role="alert">{error}<button className={styles.add} onClick={load}>重试</button></div>
      : !cards ? <div className={styles.empty}><LoaderCircle className="spin" aria-label="正在读取" /></div>
      : cards.length === 0 ? <div className={`glass ${styles.empty}`}>
        <KeyRound size={34} aria-hidden="true" />暂无 API
        <button className={styles.add} onClick={() => setEditing("new")}><Plus size={18} />添加 API</button>
      </div>
      : !matches?.length ? <div className={styles.empty} role="status">没有匹配的 API</div>
      : <div className={styles.grid}>{matches.map(card =>
        <ApiCard key={card.revision} card={card} onEdit={() => setEditing(card)} />
      )}</div>}
    {editing && cards && <CardDialog card={editing === "new" ? null : editing} onClose={close}
      onSave={(id, card) => { saved(id, card); close(); }} />}
  </main>;
}

function ApiCard({ card, onEdit }: { card: Card; onEdit: () => void }) {
  const { request } = useApiCards();
  const [expanded, setExpanded] = useState(false);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: "show" | "copy" } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!secret && !busy) return;
    function conceal() {
      if (!document.hidden) return;
      pending.current?.abort();
      setSecret(null);
    }
    document.addEventListener("visibilitychange", conceal);
    return () => document.removeEventListener("visibilitychange", conceal);
  }, [secret, busy]);
  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(() => setSecret(null), 30000);
    return () => clearTimeout(timer);
  }, [secret]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function act(action: "url" | "copy" | "show", keyId = "url") {
    setError("");
    if (action === "show" && secret?.id === keyId) { setSecret(null); return; }
    try {
      let value = card.url;
      if (action !== "url") {
        const controller = new AbortController();
        pending.current = controller;
        setSecret(null);
        setBusy({ id: keyId, action });
        const result = await request<{ apiKey: string }>("POST", { action: "reveal", id: card.id, keyId }, controller.signal);
        if (controller.signal.aborted || document.hidden) return;
        value = result.apiKey;
        if (action === "show") { setSecret({ id: keyId, value }); return; }
      }
      try {
        await navigator.clipboard.writeText(value);
        setCopied(keyId);
      } catch { setError("复制失败，请手动选择并复制"); }
    } catch (error) {
      if (!pending.current?.signal.aborted) setError(errorMessage(error));
    } finally {
      if (action !== "url") setBusy(null);
    }
  }

  return <article className={`glass ${styles.card}`} aria-label={card.name}>
    <header>
      <span className={styles.initial} data-tint={card.name.codePointAt(0)! % 5} aria-hidden="true">{Array.from(card.name)[0].toUpperCase()}</span>
      <h2 title={card.name}>{card.name}</h2>
      <button title="编辑" aria-label={`编辑 ${card.name}`} disabled={!!busy} onClick={() => { setSecret(null); onEdit(); }}><Pencil size={16} /></button>
    </header>
    <div className={styles.row}>
      <Link2 size={16} aria-label="API 地址" />
      <code title={card.url}>{card.url.split(/(?<=[/.?&=-])/).map((part, index) =>
        <span key={index}>{part}<wbr /></span>
      )}</code>
      <button title="复制地址" aria-label="复制地址" onClick={() => void act("url")}>{copied === "url" ? <Check size={17} /> : <Copy size={16} />}</button>
    </div>
    {(expanded ? card.keys : card.keys.slice(0, 2)).map(({ id, label }, index) => {
      const title = label || (card.keys.length > 1 ? `密钥 ${index + 1}` : "");
      const value = secret?.id === id ? secret.value : "";
      const toggle = value ? "隐藏 API Key" : "查看 API Key";
      return <div className={styles.row} key={id} role="group" aria-label={title || "API Key"}>
        <KeyRound size={16} aria-hidden="true" />
        <div className={value ? `${styles.keyValue} ${styles.revealed}` : styles.keyValue}>
          {title && <span title={title}>{title}</span>}
          <code className={value ? styles.visible : styles.mask}>{value || (title ? "••••••" : "••••••••••••")}</code>
        </div>
        <button title={toggle} aria-label={toggle} disabled={!!busy} onClick={() => void act("show", id)}>
          {busy?.id === id && busy.action === "show" ? <LoaderCircle className="spin" size={17} /> : value ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
        <button title="复制 API Key" aria-label="复制 API Key" disabled={!!busy} onClick={() => void act("copy", id)}>
          {busy?.id === id && busy.action === "copy" ? <LoaderCircle className="spin" size={16} /> : copied === id ? <Check size={17} /> : <Copy size={16} />}
        </button>
      </div>;
    })}
    {card.keys.length > 2 && <button className={styles.more} aria-expanded={expanded} disabled={!!busy}
      onClick={() => { setExpanded(!expanded); setSecret(null); }}>
      {expanded ? <>收起密钥<ChevronUp size={15} /></> : <>展开另外 {card.keys.length - 2} 个密钥<ChevronDown size={15} /></>}
    </button>}
    <span className="sr-only" role="status">{copied && (copied === "url" ? "地址已复制" : "API Key 已复制")}</span>
    {error && <p className="dialog-message" role="alert">{error}</p>}
  </article>;
}

function CardDialog({ card, onClose, onSave }: {
  card: Card | null; onClose: () => void; onSave: (id: string, card?: Card) => void;
}) {
  const { request } = useApiCards();
  const nextRow = useRef(0);
  const [rows, setRows] = useState<{ row: string; id?: string; label: string }[]>(() =>
    card?.keys.map(key => ({ ...key, row: key.id })) ?? [{ row: "0", label: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = form.getAll("apiKey");
    const labels = form.getAll("keyLabel");
    const keys = rows.map(({ id }, index) => ({
      id, label: String(labels[index]).trim(), apiKey: String(values[index]).trim() || undefined
    }));
    if (keys.some(key => !key.id && !key.apiKey)) { setError("请输入 API Key"); return; }
    setBusy(true);
    setError("");
    try {
      const result = await request<{ card: Card }>(card ? "PATCH" : "POST", {
        ...(card ? { id: card.id, revision: card.revision } : { action: "create" }),
        name: form.get("name"), url: form.get("url"), keys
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
      <div className={styles.keyList}>
        <div className={styles.keyHeading}>API Key
          {rows.length < 50 && <button type="button" disabled={busy} onClick={() => {
            const row = String(++nextRow.current);
            setRows([...rows, { row, label: "" }]);
          }}><Plus size={16} />添加密钥</button>}
        </div>
        {rows.map(({ row, id, label }, index) => <div className={styles.keyInputs} key={row}>
          <input name="keyLabel" aria-label={`密钥 ${index + 1} 名称`} defaultValue={label} maxLength={40} placeholder="名称（选填）"
            autoFocus={!id && row !== "0"} />
          <input name="apiKey" aria-label={`API Key ${index + 1}`} type="password" autoComplete="new-password"
            required={!id} maxLength={8192} placeholder={id ? "留空保留原密钥" : "输入 API Key"} />
          {rows.length > 1 && <button type="button" disabled={busy} title="移除密钥" aria-label={`移除密钥 ${index + 1}`}
            onClick={() => setRows(rows.filter(item => item.row !== row))}><X size={17} /></button>}
        </div>)}
      </div>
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
