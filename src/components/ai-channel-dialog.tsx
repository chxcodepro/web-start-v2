"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, Check, Edit3, LoaderCircle, Plus, Server, Trash2, Zap } from "lucide-react";
import { ManageDialog } from "@/components/manage-dialog";

// 网页上管理 AI 渠道：可以保存多个，点选哪个就用哪个；不选时用 Vercel 环境变量里的配置
// 密钥只上传不回显，列表里只显示末尾几位

type Provider = "auto" | "deepseek" | "openai" | "anthropic" | "gemini" | "compatible";

type Channel = {
  id: string;
  name: string;
  provider: Provider;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  apiKeyHint: string;
  isActive: boolean;
  resolved: { label: string; model: string } | { error: string };
};

type ChannelData = {
  channels: Channel[];
  env: { configured: false } | { configured: true; label: string; model: string };
  providers: Record<Exclude<Provider, "auto">, { label: string; defaultModel: string }>;
};

type Draft = { id: string | null; name: string; provider: Provider; baseUrl: string; apiKey: string; model: string; reasoningEffort: string };

const emptyDraft: Draft = { id: null, name: "", provider: "auto", baseUrl: "", apiKey: "", model: "", reasoningEffort: "" };

const providerOptions: Array<{ value: Provider; label: string }> = [
  { value: "auto", label: "自动识别（官方地址自动判断，其余按 DeepSeek）" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic（Claude）" },
  { value: "gemini", label: "Gemini" },
  { value: "compatible", label: "其他 OpenAI 兼容接口（中转、通义、Kimi 等）" }
];

const effortOptions = [
  { value: "", label: "默认" },
  ...["none", "minimal", "low", "medium", "high", "xhigh", "max"].map((value) => ({ value, label: value }))
];

const baseUrlExamples: Record<Provider, string> = {
  auto: "https://api.deepseek.com",
  deepseek: "https://api.deepseek.com",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
  compatible: "https://example.com/v1"
};

function host(url: string) {
  try { return new URL(url).host; } catch { return url; }
}

async function request(method: string, body?: unknown) {
  const response = await fetch("/api/manage/ai-channels", { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? "操作失败");
  return result;
}

// 只在打开时挂载，每次打开都是全新的状态
export function AiChannelDialog({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<ChannelData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "test" | "activate" | "delete">("");
  const [message, setMessage] = useState<{ text: string; ok?: boolean } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setLoadError("");
    try { setData(await request("GET")); }
    catch (error) { setLoadError(error instanceof Error ? error.message : "读取失败"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    let cancelled = false;
    request("GET")
      .then((result: ChannelData) => { if (!cancelled) setData(result); })
      .catch((error: unknown) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : "读取失败"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);
  const editing = draft !== null;
  const existing = draft?.id ? data?.channels.find((channel) => channel.id === draft.id) : undefined;
  const defaultModel = draft && draft.provider !== "auto" ? data?.providers[draft.provider]?.defaultModel ?? "" : "";

  function startEdit(channel?: Channel) {
    setMessage(null);
    setDraft(channel ? { id: channel.id, name: channel.name, provider: channel.provider, baseUrl: channel.baseUrl, apiKey: "", model: channel.model, reasoningEffort: channel.reasoningEffort } : { ...emptyDraft });
  }

  const payload = (value: Draft) => ({ name: value.name, provider: value.provider, baseUrl: value.baseUrl, apiKey: value.apiKey || undefined, model: value.model, reasoningEffort: value.reasoningEffort });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy("save"); setMessage(null);
    try {
      setData(draft.id ? await request("PATCH", { id: draft.id, ...payload(draft) }) : await request("POST", { action: "create", ...payload(draft) }));
      setDraft(null);
      setMessage({ text: draft.id ? "已保存" : "已添加", ok: true });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : "保存失败" }); }
    finally { setBusy(""); }
  }

  async function test() {
    if (!draft) return;
    setBusy("test"); setMessage(null);
    try {
      const result = await request("POST", { action: "test", id: draft.id ?? undefined, ...payload(draft) });
      setMessage({ text: `连接成功：${result.provider} · ${result.model}，用时 ${(result.ms / 1000).toFixed(1)} 秒`, ok: true });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : "测试失败" }); }
    finally { setBusy(""); }
  }

  async function activate(id: string | null) {
    setBusy("activate"); setMessage(null);
    try { setData(await request("POST", { action: "activate", id })); }
    catch (error) { setMessage({ text: error instanceof Error ? error.message : "切换失败" }); }
    finally { setBusy(""); }
  }

  async function remove(channel: Channel) {
    if (!window.confirm(`删除渠道「${channel.name}」？保存的密钥会一起删除。`)) return;
    setBusy("delete"); setMessage(null);
    try { setData(await request("DELETE", { id: channel.id })); setMessage({ text: "已删除", ok: true }); }
    catch (error) { setMessage({ text: error instanceof Error ? error.message : "删除失败" }); }
    finally { setBusy(""); }
  }

  const activeId = data?.channels.find((channel) => channel.isActive)?.id ?? null;

  return <ManageDialog open title={editing ? (draft?.id ? "编辑 AI 渠道" : "添加 AI 渠道") : "AI 渠道"} description={editing ? "保存前可以先测试连接" : "Star 中文备注和「AI 分析」用这里选中的渠道"} icon={<Bot size={20} />} onClose={close}>
    {!editing && <div className="ai-channels">
      {loading && !data && <p className="ai-channel-status"><LoaderCircle className="spin" size={16} aria-hidden="true" />正在读取…</p>}
      {loadError && <div className="field-hint" role="alert"><span>无法读取渠道</span>{loadError}<button type="button" className="soft-button ai-channel-retry" onClick={() => void load()}>重试</button></div>}
      {data && <>
        <fieldset className="download-files ai-channel-list" disabled={Boolean(busy)}>
          <legend>当前使用</legend>
          {data.channels.map((channel) => <div key={channel.id} className={`download-file-option ai-channel-option ${channel.isActive ? "selected" : ""}`}>
            <label className="ai-channel-pick">
              <input type="radio" name="aiChannel" checked={channel.isActive} onChange={() => void activate(channel.id)} />
              <span className="download-file-copy">
                <strong>{channel.name}</strong>
                <small>{"error" in channel.resolved ? channel.resolved.error : `${channel.resolved.label} · ${channel.resolved.model}`} · {host(channel.baseUrl)} · 密钥 {channel.apiKeyHint}</small>
              </span>
            </label>
            <button type="button" className="ai-channel-icon-button" aria-label={`编辑 ${channel.name}`} title="编辑" onClick={() => startEdit(channel)}><Edit3 size={16} aria-hidden="true" /></button>
            <button type="button" className="ai-channel-icon-button danger" aria-label={`删除 ${channel.name}`} title="删除" onClick={() => void remove(channel)}><Trash2 size={16} aria-hidden="true" /></button>
          </div>)}
          <label className={`download-file-option ${activeId ? "" : "selected"}`}>
            <input type="radio" name="aiChannel" checked={!activeId} onChange={() => void activate(null)} />
            <span className="download-file-icon"><Server size={17} aria-hidden="true" /></span>
            <span className="download-file-copy">
              <strong>环境变量（Vercel 后台）</strong>
              <small>{data.env.configured ? `${data.env.label} · ${data.env.model}` : "没有配置 AI_BASE_URL 和 AI_API_KEY，选这一项时 AI 功能不可用"}</small>
            </span>
          </label>
        </fieldset>
        <div className="dialog-actions split">
          <button type="button" className="soft-button" disabled={Boolean(busy)} onClick={() => startEdit()}><Plus size={17} aria-hidden="true" />添加渠道</button>
          <span />
          {busy === "activate" && <LoaderCircle className="spin" size={17} aria-label="正在切换" />}
          <button type="button" className="primary-button" onClick={close}><Check size={17} aria-hidden="true" />完成</button>
        </div>
      </>}
      {message && <p className={`dialog-message ${message.ok ? "is-ok" : ""}`} role="status">{message.text}</p>}
    </div>}

    {editing && draft && <form className="dialog-form" onSubmit={(event) => void save(event)}>
      <label>名称<input data-autofocus required maxLength={40} placeholder="例如：DeepSeek 官方、某某中转" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>接口格式<select value={draft.provider} onChange={(event) => setDraft({ ...draft, provider: event.target.value as Provider })}>{providerOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <label>接口地址<input required type="url" maxLength={500} placeholder={baseUrlExamples[draft.provider]} value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} /></label>
      <label>密钥<input type="password" autoComplete="off" maxLength={500} required={!draft.id} placeholder={existing ? `已保存（${existing.apiKeyHint}），留空不修改` : "sk-..."} value={draft.apiKey} onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} /></label>
      <div className="ai-channel-row">
        <label>模型<input maxLength={120} required={draft.provider === "compatible"} placeholder={draft.provider === "compatible" ? "必填，例如 qwen-plus" : defaultModel ? `默认 ${defaultModel}` : "留空用默认模型"} value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} /></label>
        <label>推理强度<select value={draft.reasoningEffort} onChange={(event) => setDraft({ ...draft, reasoningEffort: event.target.value })}>{effortOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      </div>
      <p className="field-hint"><span>地址怎么填</span>OpenAI 格式填到 /v1 为止，也可以填完整的 /chat/completions；Anthropic 格式填到 /v1 之前；Gemini 可以只填域名。密钥加密保存在数据库里，之后只显示末尾几位。</p>
      <div className="dialog-actions split">
        <button type="button" className="soft-button" disabled={Boolean(busy)} onClick={() => void test()}>{busy === "test" ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Zap size={16} aria-hidden="true" />}测试连接</button>
        <span />
        <button type="button" className="soft-button" disabled={Boolean(busy)} onClick={() => { setDraft(null); setMessage(null); }}>返回</button>
        <button type="submit" className="primary-button" disabled={Boolean(busy)}>{busy === "save" ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <Check size={17} aria-hidden="true" />}保存</button>
      </div>
      {message && <p className={`dialog-message ${message.ok ? "is-ok" : ""}`} role="status">{message.text}</p>}
    </form>}
  </ManageDialog>;
}
