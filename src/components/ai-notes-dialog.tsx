"use client";

import { useRef, useState } from "react";
import { Check, LoaderCircle, Sparkles, Square } from "lucide-react";
import { ManageDialog } from "@/components/manage-dialog";

// 「AI 备注」一键按钮：不用一个个点进项目里点「AI 分析」
// - 补全缺少的备注：英文简介翻译成中文，没有简介的读 README 生成；自己写过的备注不动
// - 重新生成勾选的项目：读 README 重写备注，会覆盖原来的备注
// 每次请求只处理一部分，这里循环请求并显示进度，写进去的备注随时同步到页面

type Mode = "missing" | "selected";
type Failure = { id: string; repo: string; error: string };

// 和服务端 REGENERATE_BATCH 一致
const BATCH = 4;
// 补全模式每次请求处理约 45 秒，最多连续请求这么多次
const MAX_ROUNDS = 30;

async function post(body?: unknown) {
  const response = await fetch("/api/github/notes", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? `请求失败（${response.status}）`);
  return result;
}

export function AiNotesDialog({ selected, onNotes, onClose }: {
  selected: Array<{ id: string; title: string }>;
  onNotes: (notes: Record<string, string>) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>(selected.length ? "selected" : "missing");
  const [phase, setPhase] = useState<"choose" | "running" | "done">("choose");
  const [progress, setProgress] = useState({ done: 0, total: 0, text: "" });
  const [written, setWritten] = useState(0);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [error, setError] = useState("");
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);

  function apply(notes: Record<string, string> | undefined) {
    const count = Object.keys(notes ?? {}).length;
    if (!count) return 0;
    onNotes(notes!);
    setWritten((value) => value + count);
    return count;
  }

  async function fillMissing() {
    let total = 0;
    for (let round = 0; round < MAX_ROUNDS && !stopRef.current; round += 1) {
      const result = await post();
      if (result.skipped) throw new Error(result.skipped);
      const count = apply(result.notes);
      total += count;
      const pending = result.pending ?? 0;
      setProgress({ done: total, total: total + pending, text: pending ? `已写入 ${total} 条，还剩 ${pending} 个` : `已写入 ${total} 条` });
      if (result.error && !count) throw new Error(result.error);
      if (!pending || !count) break;
    }
  }

  async function regenerate() {
    const ids = selected.map((item) => item.id);
    setProgress({ done: 0, total: ids.length, text: `0 / ${ids.length}` });
    for (let start = 0; start < ids.length && !stopRef.current; start += BATCH) {
      const result = await post({ ids: ids.slice(start, start + BATCH) });
      apply(result.notes);
      if (result.failed?.length) {
        const titles = new Map(selected.map((item) => [item.id, item.title]));
        setFailures((current) => [...current, ...result.failed.map((item: Failure) => ({ ...item, repo: item.repo || titles.get(item.id) || item.id }))]);
      }
      const done = Math.min(start + BATCH, ids.length);
      setProgress({ done, total: ids.length, text: `${done} / ${ids.length}` });
      // 密钥、余额这类错误后面每个都会失败，直接停
      if (result.fatal) throw new Error(result.fatal);
    }
  }

  async function start() {
    stopRef.current = false; setStopping(false);
    setPhase("running"); setError(""); setFailures([]); setWritten(0);
    setProgress({ done: 0, total: 0, text: "正在准备…" });
    try {
      if (mode === "missing") await fillMissing();
      else await regenerate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "生成备注失败");
    } finally {
      setPhase("done");
    }
  }

  const running = phase === "running";
  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const requestStop = () => { stopRef.current = true; setStopping(true); };
  const close = () => { if (running) requestStop(); else onClose(); };

  return <ManageDialog open title="AI 备注" description="批量生成中文备注，不用一个个点进项目" icon={<Sparkles size={20} />} onClose={close}>
    <div className="ai-notes">
      {phase === "choose" && <>
        <fieldset className="download-files">
          <legend>处理哪些项目</legend>
          <label className={`download-file-option ${mode === "missing" ? "selected" : ""}`}>
            <input type="radio" name="aiNotesMode" checked={mode === "missing"} onChange={() => setMode("missing")} />
            <span className="download-file-copy"><strong>补全缺少的备注</strong><small>英文简介翻译成中文，没有简介的读 README 生成；自己写过的备注不会动</small></span>
          </label>
          <label className={`download-file-option ${mode === "selected" ? "selected" : ""} ${selected.length ? "" : "is-disabled"}`}>
            <input type="radio" name="aiNotesMode" checked={mode === "selected"} disabled={!selected.length} onChange={() => setMode("selected")} />
            <span className="download-file-copy"><strong>{selected.length ? `重新生成勾选的 ${selected.length} 个项目` : "重新生成勾选的项目"}</strong><small>{selected.length ? "读 README 重写备注，会覆盖原来的备注，包括你自己写的" : "先在管理模式里勾选项目"}</small></span>
          </label>
        </fieldset>
        <div className="dialog-actions">
          <button type="button" className="soft-button" onClick={onClose}>取消</button>
          <button type="button" className="primary-button" data-autofocus onClick={() => void start()}><Sparkles size={17} aria-hidden="true" />{mode === "selected" ? `覆盖 ${selected.length} 条备注` : "开始补全"}</button>
        </div>
      </>}

      {phase !== "choose" && <>
        <div className="ai-notes-progress" role="status" aria-live="polite">
          <p>{running ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}<span>{running ? progress.text : error || stopping ? `已停止：写入了 ${written} 条` : written ? `完成：写入了 ${written} 条备注` : "没有需要补的备注"}</span></p>
          {progress.total > 0 && <div className="ai-notes-bar" aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>}
        </div>
        {error && <p className="dialog-message" role="alert">{error}</p>}
        {failures.length > 0 && <details className="ai-notes-failures"><summary>{failures.length} 个没有生成</summary><ul>{failures.map((item) => <li key={item.id}><strong>{item.repo}</strong>{item.error}</li>)}</ul></details>}
        <div className="dialog-actions">
          {running
            ? <button type="button" className="soft-button" disabled={stopping} onClick={requestStop}><Square size={15} aria-hidden="true" />{stopping ? "正在停止…" : "处理完这一批后停止"}</button>
            : <button type="button" className="primary-button" onClick={onClose}><Check size={17} aria-hidden="true" />完成</button>}
        </div>
      </>}
    </div>
  </ManageDialog>;
}
