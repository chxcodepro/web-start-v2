import assert from "node:assert/strict";
import { test } from "node:test";
import "./register-alias.mjs";
const { REPO_PATTERN, buildOverview, filterBookmarks, filterStars, findStar, matchGroup, paginate, reorderGroups, repoKey, toBookmarkViews, toStarViews, urlKey } = await import("../src/lib/mcp-collection.ts");

const star = (overrides) => ({
  id: overrides.fullName, githubRepoId: 1, groupId: null, displayName: null, htmlUrl: `https://github.com/${overrides.fullName}`,
  description: null, language: null, topics: [], starsCount: 0, ownerAvatarUrl: null, tags: [], note: null, sortOrder: 0,
  isPublic: true, isActive: true, starredAt: null, syncedAt: null, repoUpdatedAt: null, ...overrides
});

const starGroups = [
  { id: "g1", kind: "github", name: "AI 工具", sortOrder: 0, isPublic: true, items: [
    star({ fullName: "acme/llm-kit", language: "Python", topics: ["llm", "agent"], starsCount: 900, note: "大模型工具箱", starredAt: "2026-11-01" }),
    star({ fullName: "acme/rag", language: "TypeScript", topics: ["llm"], starsCount: 50, description: "Retrieval toolkit", starredAt: "2026-11-20", isPublic: false })
  ] },
  { id: "ungrouped", kind: "github", name: "未分组", sortOrder: 9999, isPublic: true, items: [
    star({ fullName: "foo/react-ui", language: "TypeScript", topics: ["react"], starsCount: 300, starredAt: "2026-10-01" })
  ] }
];

const bookmarkGroups = [
  { id: "b1", kind: "bookmark", name: "开发", sortOrder: 0, isPublic: true, items: [
    { id: "x1", groupId: "b1", title: "MDN", url: "https://developer.mozilla.org", description: "Web 文档", faviconUrl: null, tags: ["docs"], sortOrder: 0, isPublic: true },
    { id: "x2", groupId: "b1", title: "GitHub", url: "https://www.github.com", description: null, faviconUrl: null, tags: [], sortOrder: 1, isPublic: false }
  ] }
];

test("visibility is only exposed to the owner", () => {
  assert.equal("isPublic" in toStarViews(starGroups, false)[0], false);
  assert.equal(toStarViews(starGroups, true)[1].isPublic, false);
  assert.equal(toBookmarkViews(bookmarkGroups, true)[1].isPublic, false);
});

test("group names match case-insensitively, exact first then partial", () => {
  assert.equal(matchGroup(["AI 工具", "AI"], "ai"), "AI");
  assert.equal(matchGroup(["AI 工具", "开发"], "工具"), "AI 工具");
  assert.equal(matchGroup(["AI 工具"], "不存在"), null);
});

test("star filters combine and search ranks by relevance", () => {
  const items = toStarViews(starGroups, false);
  assert.deepEqual(filterStars(items, { topic: "LLM" }).items.map((item) => item.repo), ["acme/llm-kit", "acme/rag"]);
  assert.deepEqual(filterStars(items, { language: "typescript", sort: "stars" }).items.map((item) => item.repo), ["foo/react-ui", "acme/rag"]);
  assert.deepEqual(filterStars(items, { sort: "starred" }).items.map((item) => item.repo), ["acme/rag", "acme/llm-kit", "foo/react-ui"]);
  // 多个词都要命中，仓库名命中比简介命中排得更前
  assert.deepEqual(filterStars(items, { query: "toolkit" }).items.map((item) => item.repo), ["acme/rag"]);
  assert.deepEqual(filterStars(items, { query: "llm 工具箱" }).items.map((item) => item.repo), ["acme/llm-kit"]);
  const missing = filterStars(items, { group: "没有这个" });
  assert.equal(missing.total, 0);
  assert.match(missing.warning, /没有找到/);
});

test("bookmarks filter by group and query", () => {
  const items = toBookmarkViews(bookmarkGroups, false);
  assert.equal(filterBookmarks(items, { group: "开发" }).total, 2);
  assert.deepEqual(filterBookmarks(items, { query: "docs" }).items.map((item) => item.title), ["MDN"]);
});

test("pagination clamps limit and reports the next offset", () => {
  const page = paginate([1, 2, 3, 4, 5], 2, 2);
  assert.deepEqual(page.items, [3, 4]);
  assert.equal(page.nextOffset, 4);
  assert.equal(paginate([1, 2], 50, 0).nextOffset, null);
  assert.equal(paginate(Array.from({ length: 500 }, (_, i) => i), 9999).count, 200);
});

test("overview counts languages, topics and domains", () => {
  const overview = buildOverview(bookmarkGroups, starGroups);
  assert.equal(overview.stars.total, 3);
  assert.deepEqual(overview.stars.languages[0], { name: "TypeScript", count: 2 });
  assert.deepEqual(overview.stars.topTopics[0], { name: "llm", count: 2 });
  assert.equal(overview.stars.withoutNote, 2);
  assert.equal(overview.stars.recentlyStarred[0].repo, "acme/rag");
  assert.deepEqual(overview.bookmarks.topDomains.map((item) => item.name), ["developer.mozilla.org", "github.com"]);
});

test("stars can be found by repo name, GitHub link or id", () => {
  assert.equal(findStar(starGroups, "ACME/LLM-Kit")?.star.fullName, "acme/llm-kit");
  assert.equal(findStar(starGroups, "https://github.com/foo/react-ui/")?.groupName, "未分组");
  assert.equal(findStar(starGroups, "acme/rag")?.star.id, "acme/rag");
  assert.equal(findStar(starGroups, "other/repo"), null);
});

test("repo and url keys normalize what AI clients tend to pass", () => {
  assert.equal(repoKey("https://github.com/Vercel/Next.js/tree/canary?tab=readme"), "vercel/next.js");
  assert.equal(repoKey("acme/tool.git"), "acme/tool");
  assert.equal(REPO_PATTERN.test(repoKey("not a repo")), false);
  assert.equal(urlKey("https://www.Example.com/docs/"), urlKey("http://example.com/docs"));
  assert.notEqual(urlKey("https://example.com/a"), urlKey("https://example.com/b"));
});

test("group names are normalized so the MCP tools match them loosely", async () => {
  const { groupNameKey, normalizeGroupName } = await import("../src/lib/group-name.ts");
  assert.equal(normalizeGroupName("  “AI   工具” "), "AI 工具");
  assert.equal(groupNameKey("  “AI   工具” "), "ai工具");
  assert.equal(groupNameKey("「AI 工具」"), groupNameKey("ai工具"));
  assert.notEqual(groupNameKey("AI 工具"), groupNameKey("AI 应用"));
});

test("group reordering puts listed groups first or last and keeps the rest in place", async () => {
  const groups = ["开发", "AI 工具", "阅读", "邮箱"].map((name, index) => ({ id: `g${index}`, name }));
  const names = (result) => result.order.map((group) => group.name);
  assert.deepEqual(names(reorderGroups(groups, ["邮箱", "ai工具"])), ["邮箱", "AI 工具", "开发", "阅读"]);
  assert.deepEqual(names(reorderGroups(groups, ["开发"], "end")), ["AI 工具", "阅读", "邮箱", "开发"]);
  assert.deepEqual(names(reorderGroups(groups, ["g2"])), ["阅读", "开发", "AI 工具", "邮箱"]);
  const partial = reorderGroups(groups, ["阅读", "不存在", "阅读"]);
  assert.deepEqual(partial.missing, ["不存在"]);
  assert.deepEqual(partial.duplicated, ["阅读"]);
});
