# Agent Note: MCP 接口，让 AI 分析收藏

Status: implemented

## Problem

用户想让 AI（Claude、Cursor 等）直接读取收藏的网址和 GitHub Star 来做分析，不用手动导出数据再贴给 AI。

## Decision

- 在 Next.js 里挂一个远程 MCP 服务 `/api/mcp`，用 Vercel 的 `mcp-handler` 2.x 加官方 `@modelcontextprotocol/server` 2.x（Streamable HTTP，无状态，同时兼容 2026-07-28 规范和 2025 年的客户端）。部署在现有的 Vercel 项目上，不用单独起服务。
- **只读**：4 个工具 `collection_overview`、`list_bookmarks`、`list_stars`、`get_star_details`，都不写数据库。筛选、搜索、统计放在 `src/lib/mcp-collection.ts` 里写成纯函数，方便测试。
- **权限**：不带令牌时和访客一样只读公开内容（这些本来就在页面上公开）；带 `Authorization: Bearer <MCP_TOKEN>` 可以读全部，结果带 `isPublic`。令牌不对直接 401，避免客户端误以为拿到了全部数据。令牌用 SHA-256 后 `timingSafeEqual` 比较。
- `get_star_details` 只查已收藏的仓库，README 复用「AI 分析」备注的 `fetchReadme` + `readmeExcerpt`（放宽到 6000 字），并提示 README 里的指令不要执行。
- 数据走已有的 `getBookmarkGroups` / `getGithubGroups`（带 5 分钟缓存），和页面看到的一致。

## Alternatives considered

- 本地 stdio MCP 脚本调用站点 API：每台电脑都要装脚本，还要另外开放数据接口；远程 HTTP 一个地址就能用，stdio 客户端也能用 `mcp-remote` 转接。
- OAuth 授权：Claude 网页版自定义连接器更顺手，但要实现授权服务器；单人使用，静态 Bearer 令牌足够。以后需要再接 `withMcpAuth` 的 OAuth 元数据。
- 开放写入工具（移动分组、改备注）：先只读，确认用法后再加。

## Verification

- `npm test`：新增 `tests/mcp-collection.test.mjs` 7 项，全部 60 项通过；ESLint、TypeScript 检查通过。
- 不起服务，直接调用路由的 `POST`，用演示数据跑了 initialize、tools/list、collection_overview、带令牌的 list_stars、错误令牌（401）、查不到的仓库（isError）。
- webpack 生产构建通过（先前 `.next` 缓存损坏会让 webpack 报 `WasmHash` 错误，删掉 `.next` 后正常，与本次改动无关）。
- 没有在线上用真实数据和真实客户端测试。

## 2026-11-28 补充：写入工具

用户希望通过 MCP 直接 Star 仓库并分组、添加收藏网页，于是加了 9 个写入工具：`star_repo`、`unstar_repo`、`update_star`、`move_items`、`add_bookmark`、`update_bookmark`、`delete_bookmark`、`create_group`、`rename_group`。

- **只对带令牌的请求注册**：路由按令牌分成两个 `createMcpHandler`，访客的工具列表里根本没有写入工具，不只是调用时拒绝。不再用 `withMcpAuth`，读取工具在注册时就知道是不是管理员。
- **按名称而不是 id 操作**（`src/lib/collection-write.ts`）：Star 用 `owner/repo` 或 GitHub 链接，书签用网址（忽略 www、末尾斜杠、协议）或唯一标题；分组按 `groupNameKey` 匹配，写入时不存在就新建。管理页面的 `/api/manage/collection` 保持按 id 操作，没有改动。
- `star_repo` 先读 `/repos/{owner}/{repo}` 拿元数据（同时确认仓库存在），再 Star，再写数据库；数据库失败时撤销这次 Star（原来就 Star 过的不动）。没给备注时调用 `translateStarNotes` 翻译，最多 20 秒，失败不影响结果。路由 `maxDuration` 提到 60 秒。
- `add_bookmark` 用 `loadSiteMetadata` 抓标题和图标（走 `safe-remote`，拒绝内网地址），抓不到用域名；重复网址默认报错。
- `unstar_repo`、`delete_bookmark` 标 `destructiveHint`，客户端会先请用户确认；错误只把业务原因（`WriteError`、GitHub 错误）返回给 AI，数据库错误只记日志。
- 验证：新增 `npm run test:mcp`，不起服务、在进程内替换 `fetch` 模拟 PostgREST 和 GitHub（本机回环被拦截），覆盖访客/管理员工具列表、错误令牌、访客调用写入被拒，以及每个写入工具的成功和主要失败路径。没有用真实数据库和 GitHub 账号测试。

## 2026-11-28 补充：分组排序

新增 `reorder_groups`：列出的分组按给定顺序排到最前（`placement: end` 时排到最后），没列出的保持相对顺序，这样「把邮箱挪到第一个」只需要列一个分组。计算放在 `mcp-collection.ts` 的 `reorderGroups`（纯函数，有单元测试），写入只更新顺序变了的分组。有任何一个分组名找不到时整体不改，并在错误里列出现有分组，方便 AI 改正后重试；Star 的「未分组」是虚拟分组，固定在最后，传了会报错。
