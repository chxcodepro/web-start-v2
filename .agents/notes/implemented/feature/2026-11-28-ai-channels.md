# Agent Note: 在网页上配置 AI 渠道

Status: implemented

## Problem

Star 中文备注和「AI 分析」的 AI 配置只能写在 Vercel 环境变量里，每次换渠道都要进后台改变量、重新部署。用户的 AI 渠道经常换，希望在网页上直接配置。

## Decision

- **存进 Supabase 新表 `ai_channels`**（`004_ai_channels.sql`）：可以保存多个渠道，部分唯一索引保证同一时间只有一个 `is_active`。开了 RLS 且不建策略，只有服务端的 service_role 能读写。
- **密钥加密保存**：AES-256-GCM，密钥由 `AUTH_SECRET` 加固定前缀做 SHA-256 派生，格式 `v1.iv.tag.data`。列表接口只返回 `api_key_hint`（末尾 4 位），密钥从不回传浏览器；编辑时密钥留空表示不改。更换 `AUTH_SECRET` 后旧密钥解不开，`loadAiConfig` 返回明确的「请重新填写密钥」而不是乱码或 500。
- **优先级**：`loadAiConfig()`（`src/lib/ai-channels.ts`）先读生效的网页渠道，没有就用 `resolveAiConfig()` 读环境变量。表不存在（没执行迁移）或读取出错时安静回退到环境变量，不影响同步。`star-notes-server.ts` 的翻译和「AI 分析」改用它。
- `ai.ts` 抽出 `buildAiConfig(input, fields)`：环境变量和网页渠道走同一套地址解析和渠道识别规则，报错时按来源提示变量名（`AI_BASE_URL`）或表单字段名（「接口地址」）。`provider` 新增 `auto`，等同于不填。
- **接口** `/api/manage/ai-channels`（需要登录）：GET 列表（含环境变量是否配置、各渠道识别结果和默认模型）；POST `create` / `test` / `activate`（`id: null` 回到环境变量）；PATCH 编辑；DELETE 删除。保存前先用 `buildAiConfig` 校验，地址、模型有问题当场报错。「测试连接」发一个最小的 JSON 请求，已保存的渠道不用重新输入密钥。
- **界面**：管理工具条新增「AI 渠道」按钮（两个页面都有），对话框只在打开时挂载。列表复用下载文件的单选样式，最后一项是「环境变量（Vercel 后台）」；编辑表单包含名称、接口格式、接口地址、密钥、模型、推理强度和填写提示。

## Alternatives considered

- 只存一个渠道：实现更简单，但用户要经常在几个渠道之间切换，每次都要重填密钥。
- 密钥明文存库（只靠 RLS）：数据库备份或误开放 anon 读取时会泄露；加密的代价只是 `AUTH_SECRET` 不能随便换。
- 存在浏览器 localStorage：翻译备注发生在服务端（包括每日定时同步），浏览器里的配置用不上。

## Verification

- 新增 `npm run test:ai-channels`：内存数据库（和 MCP 冒烟测试共用 `tests/smoke-support.mjs`）+ 模拟 AI 接口，覆盖环境变量回退、新增后自动生效、数据库无明文、列表不含密钥、切换、编辑保留密钥、测试连接带上已保存的密钥、校验报错、`AUTH_SECRET` 变更后的提示、选回环境变量、删除、缺表时的回退和迁移提示。
- `npm test` 49 项、`npm run test:mcp`、TypeScript、ESLint、webpack 生产构建均通过。
- 界面没有在浏览器里实际看过（本机回环被拦截）；没有在真实 Supabase 上执行迁移。
