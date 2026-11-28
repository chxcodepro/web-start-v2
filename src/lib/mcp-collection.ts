import { groupNameKey } from "@/lib/group-name";
import type { BookmarkGroup, GithubGroup, GithubStar } from "@/lib/types";

// MCP 工具用的纯函数：把分组数据整理成给 AI 看的精简结构，并做筛选、搜索和统计
// 不依赖数据库和 Next.js，方便单元测试

export const MAX_LIMIT = 200;

export interface BookmarkView {
  id: string;
  group: string;
  title: string;
  url: string;
  description: string | null;
  tags: string[];
  isPublic?: boolean;
}

export interface StarView {
  id: string;
  group: string;
  repo: string;
  name: string | null;
  url: string;
  description: string | null;
  note: string | null;
  language: string | null;
  topics: string[];
  stars: number;
  starredAt: string | null;
  updatedAt: string | null;
  isPublic?: boolean;
}

// 只有带有效令牌时才输出公开状态，访客看到的本来就都是公开的
export function toBookmarkViews(groups: BookmarkGroup[], withVisibility: boolean): BookmarkView[] {
  return groups.flatMap((group) => group.items.map((item) => ({
    id: item.id,
    group: group.name,
    title: item.title,
    url: item.url,
    description: item.description,
    tags: item.tags,
    ...(withVisibility ? { isPublic: group.isPublic && item.isPublic } : {})
  })));
}

export function toStarView(star: GithubStar, groupName: string, withVisibility: boolean): StarView {
  return {
    id: star.id,
    group: groupName,
    repo: star.fullName,
    name: star.displayName,
    url: star.htmlUrl,
    description: star.description,
    note: star.note,
    language: star.language,
    topics: star.topics,
    stars: star.starsCount,
    starredAt: star.starredAt,
    updatedAt: star.repoUpdatedAt,
    ...(withVisibility ? { isPublic: star.isPublic } : {})
  };
}

export function toStarViews(groups: GithubGroup[], withVisibility: boolean): StarView[] {
  return groups.flatMap((group) => group.items.map((item) => toStarView(item, group.name, withVisibility)));
}

const normalize = (value: string) => value.trim().toLowerCase();

// 分组名不区分大小写，先精确匹配，没有再按包含匹配
export function matchGroup(groupNames: string[], wanted: string | undefined) {
  if (!wanted?.trim()) return null;
  const key = normalize(wanted);
  return groupNames.find((name) => normalize(name) === key) ?? groupNames.find((name) => normalize(name).includes(key)) ?? null;
}

// 空格分词，全部词都要命中（AND），命中位置越靠前权重越高
function searchScore(fields: Array<[string | null | undefined, number]>, query: string) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return 1;
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const [value, weight] of fields) {
      if (value && value.toLowerCase().includes(term)) best = Math.max(best, weight);
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

function bookmarkScore(item: BookmarkView, query: string) {
  return searchScore([[item.title, 5], [item.url, 3], [item.tags.join(" "), 3], [item.description, 2], [item.group, 1]], query);
}

function starScore(item: StarView, query: string) {
  return searchScore([[item.repo, 5], [item.name, 5], [item.topics.join(" "), 3], [item.note, 3], [item.description, 2], [item.language, 2], [item.group, 1]], query);
}

export function paginate<T>(items: T[], limit = 50, offset = 0) {
  const size = Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT);
  const start = Math.max(0, Math.floor(offset));
  const page = items.slice(start, start + size);
  const next = start + page.length;
  return { total: items.length, offset: start, count: page.length, nextOffset: next < items.length ? next : null, items: page };
}

export interface BookmarkFilter { group?: string; query?: string; limit?: number; offset?: number }

export function filterBookmarks(items: BookmarkView[], filter: BookmarkFilter) {
  const group = matchGroup([...new Set(items.map((item) => item.group))], filter.group);
  if (filter.group && !group) return { ...paginate([], filter.limit, filter.offset), group: null, warning: `没有找到名为「${filter.group}」的书签分组` };
  let result = group ? items.filter((item) => item.group === group) : items;
  if (filter.query?.trim()) {
    result = result.map((item) => ({ item, score: bookmarkScore(item, filter.query!) })).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).map((entry) => entry.item);
  }
  return { ...paginate(result, filter.limit, filter.offset), group };
}

export type StarSort = "manual" | "starred" | "stars" | "updated";

export interface StarFilter { group?: string; language?: string; topic?: string; query?: string; sort?: StarSort; limit?: number; offset?: number }

const byDateDesc = (a: string | null, b: string | null) => (b ?? "").localeCompare(a ?? "");

export function filterStars(items: StarView[], filter: StarFilter) {
  const group = matchGroup([...new Set(items.map((item) => item.group))], filter.group);
  if (filter.group && !group) return { ...paginate([], filter.limit, filter.offset), group: null, warning: `没有找到名为「${filter.group}」的 Star 分组` };
  let result = group ? items.filter((item) => item.group === group) : items;
  if (filter.language?.trim()) {
    const language = normalize(filter.language);
    result = result.filter((item) => item.language && normalize(item.language) === language);
  }
  if (filter.topic?.trim()) {
    const topic = normalize(filter.topic);
    result = result.filter((item) => item.topics.some((value) => normalize(value) === topic));
  }
  const hasQuery = Boolean(filter.query?.trim());
  if (hasQuery) {
    result = result.map((item) => ({ item, score: starScore(item, filter.query!) })).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).map((entry) => entry.item);
  }
  // 有搜索词又没指定排序时保持相关度顺序
  const sort = filter.sort ?? (hasQuery ? undefined : "manual");
  if (sort === "starred") result = [...result].sort((a, b) => byDateDesc(a.starredAt, b.starredAt));
  if (sort === "stars") result = [...result].sort((a, b) => b.stars - a.stars);
  if (sort === "updated") result = [...result].sort((a, b) => byDateDesc(a.updatedAt, b.updatedAt));
  return { ...paginate(result, filter.limit, filter.offset), group };
}

function countBy(values: string[], top: number) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([name, count]) => ({ name, count }));
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

// 收藏概况：分组和数量、语言和 topic 分布、最近收藏，帮助 AI 先了解全貌再决定往下查什么
export function buildOverview(bookmarkGroups: BookmarkGroup[], starGroups: GithubGroup[]) {
  const bookmarks = toBookmarkViews(bookmarkGroups, false);
  const stars = toStarViews(starGroups, false);
  return {
    bookmarks: {
      total: bookmarks.length,
      groups: bookmarkGroups.map((group) => ({ name: group.name, count: group.items.length })),
      topDomains: countBy(bookmarks.map((item) => hostOf(item.url)).filter((host): host is string => Boolean(host)), 15),
      topTags: countBy(bookmarks.flatMap((item) => item.tags), 15)
    },
    stars: {
      total: stars.length,
      groups: starGroups.map((group) => ({ name: group.name, count: group.items.length })).filter((group) => group.count > 0 || group.name !== "未分组"),
      withoutNote: stars.filter((item) => !item.note?.trim()).length,
      languages: countBy(stars.map((item) => item.language ?? "未知"), 20),
      topTopics: countBy(stars.flatMap((item) => item.topics), 30),
      recentlyStarred: [...stars].sort((a, b) => byDateDesc(a.starredAt, b.starredAt)).slice(0, 10).map((item) => ({ repo: item.repo, group: item.group, starredAt: item.starredAt, note: item.note ?? item.description }))
    }
  };
}

// owner/repo 或 GitHub 链接 → 小写的 owner/repo；链接后面多余的路径（/tree/main 等）去掉
export function repoKey(value: string) {
  const text = value.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, "").replace(/[?#].*$/, "");
  const [owner = "", repo = ""] = text.split("/");
  return `${owner}/${repo.replace(/\.git$/i, "")}`.toLowerCase();
}

export const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// 比较网址时忽略协议大小写、www、末尾斜杠
export function urlKey(value: string) {
  try {
    const url = new URL(value.trim());
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.hostname.replace(/^www\./, "").toLowerCase()}${path}${url.search}`;
  } catch {
    return value.trim().toLowerCase();
  }
}

// 按 id 或 owner/repo（不区分大小写）找 Star，允许直接粘贴 GitHub 链接
export function findStar(groups: GithubGroup[], wanted: string) {
  const key = repoKey(wanted);
  for (const group of groups) {
    const star = group.items.find((item) => item.id === wanted.trim() || item.fullName.toLowerCase() === key);
    if (star) return { star, groupName: group.name };
  }
  return null;
}

export type GroupPlacement = "start" | "end";

// 调整分组顺序：列出的分组按给定顺序排在最前（或最后），没列出的保持原来的相对顺序
// 分组按名称（不区分大小写和空格）或 id 匹配；找不到、重复列出的会报出来，调用方据此提示
export function reorderGroups<T extends { id: string; name: string }>(current: T[], wanted: string[], placement: GroupPlacement = "start") {
  const picked: T[] = [];
  const missing: string[] = [];
  const duplicated: string[] = [];
  for (const ref of wanted) {
    const key = groupNameKey(ref);
    const group = current.find((item) => item.id === ref.trim()) ?? current.find((item) => groupNameKey(item.name) === key);
    if (!group) missing.push(ref);
    else if (picked.includes(group)) duplicated.push(ref);
    else picked.push(group);
  }
  const rest = current.filter((group) => !picked.includes(group));
  const order = placement === "end" ? [...rest, ...picked] : [...picked, ...rest];
  return { order, missing, duplicated };
}
