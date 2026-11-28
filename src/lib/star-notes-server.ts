import { AiRequestError, requestAiJson, type AiConfig } from "@/lib/ai";
import { loadAiConfig } from "@/lib/ai-channels";
import { fetchReadme } from "@/lib/github";
import { NOTE_BATCH_SIZE, analyzeSchema, buildAnalyzePrompt, buildTranslatePrompt, needsChineseNote, needsReadmeNote, parseAnalyzeResult, parseTranslateResult, readmeExcerpt, translateSchema, type NoteSource } from "@/lib/star-notes";
import { getSupabaseAdmin } from "@/lib/supabase";

// 服务端：读写数据库、调用 AI 的部分。提示词和解析在 star-notes.ts

// translated：这次写进去的备注数量（翻译和读 README 生成的都算）；notes：写进去的内容，前端据此直接更新页面
export type NoteTranslation = { translated: number; pending: number; notes?: Record<string, string>; skipped?: string; error?: string };

const CONCURRENCY = 3;
// 剩余时间不够一次完整请求时不再开新批次，留给下一次
const MIN_BATCH_TIME = 15_000;
const MIN_README_TIME = 12_000;
// 「AI 备注」按钮每次请求最多重新生成几个，前端分批请求并显示进度
export const REGENERATE_BATCH = 4;

type StarRow = { id: string; full_name: string; description: string | null; note: string | null; topics?: string[] | null; language: string | null };

function toSource(row: StarRow): NoteSource {
  return { id: String(row.id), fullName: String(row.full_name), description: row.description, note: row.note, topics: Array.isArray(row.topics) ? row.topics.map(String) : [], language: row.language };
}

function chunk<T>(list: T[], size: number) {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, index * size + size));
}

// 只覆盖读取时的旧值：生成期间用户刚好改了备注，就保留用户写的。返回真正写进去的备注
async function saveNotes(batch: NoteSource[], notes: Map<string, string>) {
  const db = getSupabaseAdmin();
  const saved: Record<string, string> = {};
  await Promise.all(batch.map(async (star) => {
    const text = notes.get(star.id);
    if (!text) return;
    const update = db.from("github_stars").update({ note: text }).eq("id", star.id);
    const { data, error } = await (star.note === null ? update.is("note", null) : update.eq("note", star.note)).select("id");
    if (!error && data?.length) saved[star.id] = text;
  }));
  return saved;
}

// 密钥、权限、余额这类错误再试也没用，后面的请求直接不发
const isFatal = (cause: unknown) => cause instanceof AiRequestError && !cause.retryable && !cause.code;

// 读 README 写一条备注；README、简介、topics 都没有时资料太少，返回 null，不调用 AI
async function writeReadmeNote(config: AiConfig, star: NoteSource, timeoutMs: number) {
  const readme = readmeExcerpt(await fetchReadme(star.fullName));
  if (!readme && !star.description?.trim() && !star.topics?.length) return null;
  const raw = await requestAiJson(config, buildAnalyzePrompt(star, readme), { maxTokens: 1500, timeoutMs, schema: analyzeSchema });
  return parseAnalyzeResult(raw);
}

// 在时间预算内补全还没有备注的 Star：英文简介分批翻译，没有简介的逐个读 README 生成；没做完的留给下一次
export async function translateStarNotes({ budgetMs }: { budgetMs: number }): Promise<NoteTranslation> {
  const deadline = Date.now() + budgetMs;
  const { data, error } = await getSupabaseAdmin().from("github_stars").select("*").eq("is_active", true);
  if (error) throw error;
  const sources = ((data ?? []) as StarRow[]).map(toSource);
  const toTranslate = sources.filter(needsChineseNote);
  const fromReadme = sources.filter(needsReadmeNote);
  const total = toTranslate.length + fromReadme.length;
  if (!total) return { translated: 0, pending: 0 };
  const resolved = await loadAiConfig();
  if ("error" in resolved) return { translated: 0, pending: total, skipped: resolved.error };
  const { config } = resolved;

  const saved: Record<string, string> = {};
  let lastError = "";
  let stopped = false;
  // 资料太少、这次没法生成的不算进剩余数量，免得前端一直等
  let unusable = 0;

  const batches = chunk(toTranslate, NOTE_BATCH_SIZE);
  const translateWorker = async () => {
    while (batches.length && !stopped) {
      const remaining = deadline - Date.now();
      if (remaining < MIN_BATCH_TIME) return;
      const batch = batches.shift();
      if (!batch) return;
      try {
        const prompt = buildTranslatePrompt(batch);
        const raw = await requestAiJson(config, prompt.messages, { maxTokens: 4000, timeoutMs: Math.min(40_000, remaining - 3000), schema: translateSchema });
        Object.assign(saved, await saveNotes(batch, parseTranslateResult(raw, prompt)));
      } catch (cause) {
        lastError = cause instanceof Error ? cause.message : "翻译备注失败";
        if (isFatal(cause)) stopped = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, translateWorker));

  const readmeQueue = [...fromReadme];
  const readmeWorker = async () => {
    while (readmeQueue.length && !stopped) {
      const remaining = deadline - Date.now();
      if (remaining < MIN_README_TIME) return;
      const star = readmeQueue.shift();
      if (!star) return;
      try {
        const note = await writeReadmeNote(config, star, Math.min(30_000, remaining - 3000));
        if (note) Object.assign(saved, await saveNotes([star], new Map([[star.id, note]])));
        else unusable += 1;
      } catch (cause) {
        lastError = cause instanceof Error ? cause.message : "生成备注失败";
        if (isFatal(cause)) stopped = true;
      }
    }
  };
  if (!stopped) await Promise.all(Array.from({ length: Math.min(CONCURRENCY, readmeQueue.length) }, readmeWorker));

  const translated = Object.keys(saved).length;
  return { translated, pending: Math.max(0, total - translated - unusable), notes: saved, ...(lastError ? { error: lastError } : {}) };
}

// 带 HTTP 状态码的业务错误，路由按它返回
export class NoteError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// 「AI 备注」按钮：给勾选的项目重新读 README 生成备注，会覆盖原来的备注（前端先确认）
export async function regenerateStarNotes(ids: string[]) {
  const resolved = await loadAiConfig();
  if ("error" in resolved) throw new NoteError(resolved.error, 503);
  const { config } = resolved;
  const wanted = ids.slice(0, REGENERATE_BATCH);
  const { data, error } = await getSupabaseAdmin().from("github_stars").select("*").in("id", wanted).eq("is_active", true);
  if (error) throw error;
  const stars = ((data ?? []) as StarRow[]).map(toSource);
  const notes: Record<string, string> = {};
  const failed: Array<{ id: string; repo: string; error: string }> = [];
  let fatal = "";
  await Promise.all(stars.map(async (star) => {
    try {
      const note = await writeReadmeNote(config, star, 40_000);
      if (!note) { failed.push({ id: star.id, repo: star.fullName, error: "没有简介、README 和 topics，资料太少" }); return; }
      const saved = await saveNotes([star], new Map([[star.id, note]]));
      if (saved[star.id]) notes[star.id] = saved[star.id];
      else failed.push({ id: star.id, repo: star.fullName, error: "备注刚被修改过，没有覆盖" });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "生成备注失败";
      if (isFatal(cause)) fatal = message;
      failed.push({ id: star.id, repo: star.fullName, error: message });
    }
  }));
  for (const id of wanted.filter((value) => !stars.some((star) => star.id === value))) failed.push({ id, repo: "", error: "没有找到这个项目" });
  return { notes, failed, ...(fatal ? { fatal } : {}) };
}

// 编辑弹窗的「AI 分析」：结合 README 生成一条备注，只返回结果，不写数据库，由用户确认后保存
export async function analyzeStarNote(id: string) {
  const resolved = await loadAiConfig();
  if ("error" in resolved) throw new NoteError(resolved.error, 503);
  const { config } = resolved;
  const { data, error } = await getSupabaseAdmin().from("github_stars").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new NoteError("没有找到这个项目，请刷新页面后再试", 404);
  const star = toSource(data as StarRow);
  const readme = readmeExcerpt(await fetchReadme(star.fullName));
  const raw = await requestAiJson(config, buildAnalyzePrompt(star, readme), { maxTokens: 1500, timeoutMs: 45_000, schema: analyzeSchema });
  return { note: parseAnalyzeResult(raw), usedReadme: Boolean(readme), engine: { provider: config.label, model: config.model } };
}
