import { revalidateTag } from "next/cache";
import { setGithubStar } from "@/lib/github";
import { groupNameKey, normalizeGroupName } from "@/lib/group-name";
import { REPO_PATTERN, reorderGroups, repoKey, urlKey, type GroupPlacement } from "@/lib/mcp-collection";
import { loadSiteMetadata } from "@/lib/site-metadata";
import { translateStarNotes } from "@/lib/star-notes-server";
import { getSupabaseAdmin, hasDatabaseConfig } from "@/lib/supabase";
import type { GroupKind } from "@/lib/types";

// MCP 写入工具用的服务端操作：按名称找分组和条目，增删改书签、Star 和分组
// 管理页面的 /api/manage/collection 按 id 操作，这里按 AI 更容易给出的名称、仓库名、网址操作

export class WriteError extends Error {}

const UNGROUPED = "未分组";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const apiBase = "https://api.github.com";

function db() {
  if (!hasDatabaseConfig()) throw new WriteError("服务端没有配置数据库，无法修改");
  return getSupabaseAdmin();
}

function refreshStars() {
  revalidateTag("github-stars", "max");
}

type GroupRow = { id: string; name: string };

async function listGroups(kind: GroupKind) {
  const { data, error } = await db().from("groups").select("id, name").eq("kind", kind).order("sort_order");
  if (error) throw error;
  return (data ?? []) as GroupRow[];
}

function pickGroup(groups: GroupRow[], ref: string) {
  if (UUID.test(ref.trim())) return groups.find((group) => group.id === ref.trim()) ?? null;
  const key = groupNameKey(ref);
  return groups.find((group) => groupNameKey(group.name) === key) ?? null;
}

async function insertGroup(kind: GroupKind, rawName: string) {
  const name = normalizeGroupName(rawName);
  if (!name) throw new WriteError("分组名不能为空");
  if (kind === "github" && name === UNGROUPED) throw new WriteError("「未分组」是保留名称");
  const groups = await listGroups(kind);
  if (pickGroup(groups, name)) throw new WriteError(`已经有名为「${name}」的分组`);
  const { data, error } = await db().from("groups").insert({ kind, name, sort_order: groups.length, is_public: true }).select("id, name").single();
  if (error) throw error;
  return data as GroupRow;
}

// 分组不存在时按需新建；Star 的「未分组」返回 null
async function resolveGroup(kind: GroupKind, ref: string, create: boolean): Promise<{ group: GroupRow | null; created: boolean }> {
  if (kind === "github" && groupNameKey(ref) === groupNameKey(UNGROUPED)) return { group: null, created: false };
  const found = pickGroup(await listGroups(kind), ref);
  if (found) return { group: found, created: false };
  if (!create) throw new WriteError(`没有找到分组「${ref}」`);
  return { group: await insertGroup(kind, ref), created: true };
}

async function nextSortOrder(table: "bookmarks" | "github_stars", groupId: string | null) {
  let query = db().from(table).select("id", { count: "exact", head: true });
  query = groupId ? query.eq("group_id", groupId) : query.is("group_id", null);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

// ---------- 分组 ----------

export async function createGroup(kind: GroupKind, name: string) {
  const group = await insertGroup(kind, name);
  if (kind === "github") refreshStars();
  return { created: group };
}

export async function renameGroup(kind: GroupKind, ref: string, newName: string) {
  const { group } = await resolveGroup(kind, ref, false);
  if (!group) throw new WriteError("「未分组」不能改名");
  const name = normalizeGroupName(newName);
  if (!name) throw new WriteError("新名称不能为空");
  const clash = pickGroup(await listGroups(kind), name);
  if (clash && clash.id !== group.id) throw new WriteError(`已经有名为「${name}」的分组`);
  const { error } = await db().from("groups").update({ name }).eq("id", group.id).eq("kind", kind);
  if (error) throw error;
  if (kind === "github") refreshStars();
  return { renamed: { id: group.id, from: group.name, to: name } };
}

export async function reorderGroupList(kind: GroupKind, wanted: string[], placement: GroupPlacement) {
  if (kind === "github" && wanted.some((ref) => groupNameKey(ref) === groupNameKey(UNGROUPED))) throw new WriteError("「未分组」固定在最后，不参与排序");
  const current = await listGroups(kind);
  const { order, missing, duplicated } = reorderGroups(current, wanted, placement);
  // 有找不到的分组就整体不改，免得只排了一半
  if (missing.length) throw new WriteError(`没有找到这些分组：${missing.map((name) => `「${name}」`).join("、")}。现有分组：${current.map((group) => group.name).join("、")}`);
  const changed = order.map((group, index) => ({ group, index })).filter(({ group, index }) => current[index]?.id !== group.id);
  if (changed.length) {
    const results = await Promise.all(changed.map(({ group, index }) => db().from("groups").update({ sort_order: index }).eq("id", group.id).eq("kind", kind)));
    const failed = results.find((result) => result.error)?.error;
    if (failed) throw failed;
    if (kind === "github") refreshStars();
  }
  return { order: order.map((group) => group.name), changed: changed.length, ...(duplicated.length ? { ignoredDuplicates: duplicated } : {}) };
}

// ---------- Star ----------

type StarRow = { id: string; full_name: string; group_id: string | null; is_active: boolean; note: string | null };

async function findStarRow(ref: string, activeOnly = true) {
  const trimmed = ref.trim();
  let query = db().from("github_stars").select("id, full_name, group_id, is_active, note");
  if (activeOnly) query = query.eq("is_active", true);
  const { data, error } = await query;
  if (error) throw error;
  const rows = (data ?? []) as StarRow[];
  const key = repoKey(trimmed);
  return rows.find((row) => row.id === trimmed) ?? rows.find((row) => row.full_name.toLowerCase() === key) ?? null;
}

async function requireStar(ref: string) {
  const row = await findStarRow(ref);
  if (!row) throw new WriteError(`收藏里没有找到「${ref}」，可以先用 list_stars 搜索确认仓库名`);
  return row;
}

type RepoResponse = {
  id: number; full_name: string; html_url: string; description: string | null; language: string | null; topics?: string[];
  stargazers_count: number; updated_at: string; pushed_at: string | null; owner: { avatar_url: string | null };
};

async function fetchRepo(fullName: string) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new WriteError("服务端没有配置 GITHUB_TOKEN，无法 Star");
  const response = await fetch(`${apiBase}/repos/${fullName}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    cache: "no-store",
    signal: AbortSignal.timeout(8000)
  });
  if (response.status === 404) throw new WriteError(`GitHub 上没有找到仓库「${fullName}」`);
  if (!response.ok) throw new WriteError(`读取仓库信息失败（${response.status}）`);
  return await response.json() as RepoResponse;
}

export interface StarInput { repo: string; group?: string; displayName?: string; note?: string; isPublic?: boolean }

export async function starRepo(input: StarInput) {
  const fullName = repoKey(input.repo);
  if (!REPO_PATTERN.test(fullName)) throw new WriteError("仓库格式应为 owner/repo 或 GitHub 链接");
  const repo = await fetchRepo(fullName);
  const target = input.group ? await resolveGroup("github", input.group, true) : null;

  const { data: existingData, error: existingError } = await db().from("github_stars").select("id, group_id, is_active, note").eq("github_repo_id", repo.id).maybeSingle();
  if (existingError) throw existingError;
  const existing = existingData as Omit<StarRow, "full_name"> | null;
  const wasActive = Boolean(existing?.is_active);

  await setGithubStar(repo.full_name, true);

  const groupId = target ? target.group?.id ?? null : existing?.group_id ?? null;
  const row: Record<string, unknown> = {
    github_repo_id: repo.id,
    full_name: repo.full_name,
    html_url: repo.html_url,
    description: repo.description,
    language: repo.language,
    stars_count: repo.stargazers_count,
    owner_avatar_url: repo.owner.avatar_url,
    topics: (repo.topics ?? []).slice(0, 20),
    is_active: true,
    synced_at: repo.pushed_at ?? repo.updated_at,
    group_id: groupId,
    ...(wasActive ? {} : { starred_at: new Date().toISOString() }),
    ...(input.displayName !== undefined ? { display_name: input.displayName.trim() || null } : {}),
    ...(input.note !== undefined ? { note: input.note.trim() || null } : {}),
    ...(input.isPublic !== undefined ? { is_public: input.isPublic } : {})
  };
  // 新加入或换了分组的放到分组末尾
  if (!existing || existing.group_id !== groupId || !wasActive) row.sort_order = await nextSortOrder("github_stars", groupId);

  const save = async (values: Record<string, unknown>) => existing
    ? db().from("github_stars").update(values).eq("id", existing.id).select("id").single()
    : db().from("github_stars").insert(values).select("id").single();
  let { data: saved, error } = await save(row);
  if (error && /topics/i.test(error.message ?? "")) {
    // 数据库还没执行 003_star_topics.sql 时不写 topics
    const withoutTopics = { ...row };
    delete withoutTopics.topics;
    ({ data: saved, error } = await save(withoutTopics));
  }
  if (error || !saved) {
    // 数据库没写进去就撤销这次 Star，原来就 Star 过的不动
    if (!wasActive) await setGithubStar(repo.full_name, false).catch(() => undefined);
    throw error ?? new WriteError("保存失败");
  }
  refreshStars();

  // 没给备注时，和同步一样补备注：英文简介翻译，没有简介的读 README 生成；AI 没配置或失败都不影响结果
  let note: string | null = input.note?.trim() || existing?.note || null;
  if (!note) {
    const result = await translateStarNotes({ budgetMs: 20_000 }).catch(() => null);
    if (result?.translated) {
      refreshStars();
      const { data } = await db().from("github_stars").select("note").eq("id", saved.id).maybeSingle();
      note = (data as { note: string | null } | null)?.note ?? null;
    }
  }

  return {
    starred: repo.full_name,
    id: String(saved.id),
    alreadyStarred: wasActive,
    group: target ? target.group?.name ?? UNGROUPED : undefined,
    createdGroup: target?.created ? target.group?.name : undefined,
    note,
    description: repo.description
  };
}

export async function unstarRepo(ref: string) {
  const star = await requireStar(ref);
  await setGithubStar(star.full_name, false);
  const { error } = await db().from("github_stars").update({ is_active: false, synced_at: new Date().toISOString() }).eq("id", star.id);
  if (error) {
    await setGithubStar(star.full_name, true).catch(() => undefined);
    throw error;
  }
  refreshStars();
  return { unstarred: star.full_name };
}

export interface StarUpdate { repo: string; group?: string; displayName?: string; note?: string; isPublic?: boolean }

export async function updateStar(input: StarUpdate) {
  const star = await requireStar(input.repo);
  const values: Record<string, unknown> = {};
  let groupName: string | undefined;
  let createdGroup: string | undefined;
  if (input.group !== undefined) {
    const target = await resolveGroup("github", input.group, true);
    const groupId = target.group?.id ?? null;
    groupName = target.group?.name ?? UNGROUPED;
    if (target.created) createdGroup = groupName;
    if (groupId !== star.group_id) {
      values.group_id = groupId;
      values.sort_order = await nextSortOrder("github_stars", groupId);
    }
  }
  if (input.displayName !== undefined) values.display_name = input.displayName.trim() || null;
  if (input.note !== undefined) values.note = input.note.trim() || null;
  if (input.isPublic !== undefined) values.is_public = input.isPublic;
  if (!Object.keys(values).length) return { updated: star.full_name, changed: [] as string[], group: groupName };
  const { error } = await db().from("github_stars").update(values).eq("id", star.id);
  if (error) throw error;
  refreshStars();
  return { updated: star.full_name, changed: Object.keys(values).filter((key) => key !== "sort_order"), group: groupName, createdGroup };
}

// ---------- 书签 ----------

type BookmarkRow = { id: string; title: string; url: string; group_id: string };

async function listBookmarkRows() {
  const { data, error } = await db().from("bookmarks").select("id, title, url, group_id");
  if (error) throw error;
  return (data ?? []) as BookmarkRow[];
}

// 按 id、网址或唯一的标题找书签
function pickBookmark(rows: BookmarkRow[], ref: string) {
  const trimmed = ref.trim();
  const byId = rows.find((row) => row.id === trimmed);
  if (byId) return byId;
  if (/^https?:\/\//i.test(trimmed)) return rows.find((row) => urlKey(row.url) === urlKey(trimmed)) ?? null;
  const byTitle = rows.filter((row) => row.title.trim().toLowerCase() === trimmed.toLowerCase());
  if (byTitle.length > 1) throw new WriteError(`有 ${byTitle.length} 个书签都叫「${ref}」，请改用网址或 id`);
  return byTitle[0] ?? null;
}

async function requireBookmark(ref: string) {
  const row = pickBookmark(await listBookmarkRows(), ref);
  if (!row) throw new WriteError(`没有找到书签「${ref}」，可以先用 list_bookmarks 搜索确认`);
  return row;
}

function checkUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new WriteError("网址格式不正确，需要以 http:// 或 https:// 开头");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new WriteError("网址只支持 http 或 https");
  return url.toString();
}

export interface BookmarkInput { url: string; group: string; title?: string; description?: string; tags?: string[]; isPublic?: boolean; allowDuplicate?: boolean }

export async function addBookmark(input: BookmarkInput) {
  const url = checkUrl(input.url);
  const rows = await listBookmarkRows();
  const duplicate = rows.find((row) => urlKey(row.url) === urlKey(url));
  if (duplicate && !input.allowDuplicate) {
    const groups = await listGroups("bookmark");
    throw new WriteError(`这个网址已经收藏过了：「${duplicate.title}」，在「${groups.find((group) => group.id === duplicate.group_id)?.name ?? "未知分组"}」分组。确实要再加一条请传 allowDuplicate: true`);
  }
  const { group, created } = await resolveGroup("bookmark", input.group, true);
  if (!group) throw new WriteError("书签必须放进一个分组");

  // 没给标题时抓网页标题和图标；抓不到就用域名
  let title = input.title?.trim() ?? "";
  let faviconUrl: string | null = null;
  const metadata = await loadSiteMetadata(url).catch(() => null);
  if (metadata) {
    faviconUrl = metadata.iconUrl;
    if (!title) title = metadata.title;
  }
  if (!title) title = new URL(url).hostname.replace(/^www\./, "");

  const { data, error } = await db().from("bookmarks").insert({
    group_id: group.id,
    title: title.slice(0, 80),
    url,
    favicon_url: faviconUrl,
    description: input.description?.trim().slice(0, 300) || null,
    tags: (input.tags ?? []).map((tag) => tag.trim()).filter(Boolean).slice(0, 20),
    is_public: input.isPublic ?? true,
    sort_order: await nextSortOrder("bookmarks", group.id)
  }).select("id, title, url").single();
  if (error) throw error;
  return { added: data, group: group.name, createdGroup: created ? group.name : undefined };
}

export interface BookmarkUpdate { bookmark: string; title?: string; url?: string; description?: string; group?: string; tags?: string[]; isPublic?: boolean }

export async function updateBookmark(input: BookmarkUpdate) {
  const row = await requireBookmark(input.bookmark);
  const values: Record<string, unknown> = {};
  let groupName: string | undefined;
  let createdGroup: string | undefined;
  if (input.group !== undefined) {
    const { group, created } = await resolveGroup("bookmark", input.group, true);
    if (!group) throw new WriteError("书签必须放进一个分组");
    groupName = group.name;
    if (created) createdGroup = group.name;
    if (group.id !== row.group_id) {
      values.group_id = group.id;
      values.sort_order = await nextSortOrder("bookmarks", group.id);
    }
  }
  if (input.title !== undefined) {
    if (!input.title.trim()) throw new WriteError("标题不能为空");
    values.title = input.title.trim().slice(0, 80);
  }
  if (input.url !== undefined) values.url = checkUrl(input.url);
  if (input.description !== undefined) values.description = input.description.trim().slice(0, 300) || null;
  if (input.tags !== undefined) values.tags = input.tags.map((tag) => tag.trim()).filter(Boolean).slice(0, 20);
  if (input.isPublic !== undefined) values.is_public = input.isPublic;
  if (!Object.keys(values).length) return { updated: row.title, changed: [] as string[], group: groupName };
  const { error } = await db().from("bookmarks").update(values).eq("id", row.id);
  if (error) throw error;
  return { updated: row.title, changed: Object.keys(values).filter((key) => key !== "sort_order"), group: groupName, createdGroup };
}

export async function deleteBookmark(ref: string) {
  const row = await requireBookmark(ref);
  const { error } = await db().from("bookmarks").delete().eq("id", row.id);
  if (error) throw error;
  return { deleted: { title: row.title, url: row.url } };
}

// ---------- 批量移动 ----------

export async function moveItems(kind: GroupKind, refs: string[], groupRef: string) {
  const { group, created } = await resolveGroup(kind, groupRef, true);
  if (kind === "bookmark" && !group) throw new WriteError("书签必须放进一个分组");
  const groupId = group?.id ?? null;
  const missing: string[] = [];
  const ids = new Set<string>();
  const names: string[] = [];
  if (kind === "bookmark") {
    const rows = await listBookmarkRows();
    for (const ref of refs) {
      const row = pickBookmark(rows, ref);
      if (!row) missing.push(ref);
      else if (!ids.has(row.id)) { ids.add(row.id); names.push(row.title); }
    }
  } else {
    const { data, error } = await db().from("github_stars").select("id, full_name").eq("is_active", true);
    if (error) throw error;
    const rows = (data ?? []) as Array<{ id: string; full_name: string }>;
    for (const ref of refs) {
      const key = repoKey(ref);
      const row = rows.find((item) => item.id === ref.trim()) ?? rows.find((item) => item.full_name.toLowerCase() === key);
      if (!row) missing.push(ref);
      else if (!ids.has(row.id)) { ids.add(row.id); names.push(row.full_name); }
    }
  }
  if (ids.size) {
    const table = kind === "bookmark" ? "bookmarks" : "github_stars";
    let query = db().from(table).update({ group_id: groupId }).in("id", [...ids]);
    if (kind === "github") query = query.eq("is_active", true);
    const { error } = await query;
    if (error) throw error;
    if (kind === "github") refreshStars();
  }
  return { moved: names, group: group?.name ?? UNGROUPED, createdGroup: created ? group?.name : undefined, notFound: missing };
}

export async function reorderItems(kind: GroupKind, ref: string, order: string[], placement: GroupPlacement = "start") {
  const { group } = await resolveGroup(kind, ref, false);
  const table = kind === "github" ? "github_stars" : "bookmarks";
  const scope = group?.id ?? null;
  let q = db().from(table).select(kind === "github" ? "id,full_name,sort_order" : "id,title,url,group_id,sort_order");
  q = scope ? q.eq("group_id",scope) : q.is("group_id",null);
  if (kind === "github") q = q.eq("is_active",true);
  const { data,error } = await q.order("sort_order").limit(501);
  if (error) throw error;
  const rows = (data ?? []) as unknown as (BookmarkRow & { full_name:string; sort_order:number })[];
  if (rows.length > 500) throw new WriteError("分组超过 500 项，未排序");
  const chosen = new Set<string>();
  for (const value of order) {
    const item = kind === "github" ? rows.find(r => r.id === value || r.full_name.toLowerCase() === repoKey(value)) : pickBookmark(rows,value);
    if (!item || chosen.has(item.id)) throw new WriteError("存在重复条目或条目不在该分组，未排序");
    chosen.add(item.id);
  }
  const rest = rows.filter(r => !chosen.has(r.id)).map(r => r.id);
  const ids = placement === "end" ? [...rest,...chosen] : [...chosen,...rest];
  const before = new Map(rows.map(r => [r.id,r.sort_order]));
  const changes = ids.map((id,i) => ({id,i})).filter(({id,i}) => before.get(id) !== i);
  for (let offset = 0; offset < changes.length; offset += 12) {
    const results = await Promise.all(changes.slice(offset,offset+12).map(({id,i}) => {
      let update = db().from(table).update({sort_order:i}).eq("id",id).eq("sort_order",before.get(id)!);
      update = scope ? update.eq("group_id",scope) : update.is("group_id",null);
      return update.select("id").single();
    }));
    if (results.some(r => r.error || !r.data)) throw new WriteError("排序未全部完成，请刷新后重试");
  }
  if (kind === "github") revalidateTag("github-stars",{expire:0});
  return {group:group?.name ?? UNGROUPED,changed:changes.length,order:ids};
}
