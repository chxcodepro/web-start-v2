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
