# Web Start Keys MCP

Windows x64 本机 stdio 工具，配合 Web Start 管理员 MCP 使用。仅供本人管理自己有权访问的渠道。安装程序可选择目录，不修改 Codex 的其他设置。

## 使用

1. 在当前 Windows 账户下使用 ModelPort。将 Codex 已授权的远程 MCP 命名为 `start-web`，地址为 `https://start.xxwee.com/api/mcp`。沿用已有 Authorization 请求头或 bearer_token_env_var，禁止把令牌发到聊天中。
2. 安装后将路径占位符换成本机路径并注册。MODELPORT_DATA 指向含 vault.bin 和 settings.json 的目录。

```powershell
codex mcp add web-start-keys --env "MODELPORT_DATA=<ModelPort 数据目录>" -- "<安装目录>\WebStartKeys.exe"
```

3. 新会话调用 `import_modelport_keys`。默认只向现有渠道查询数量，不上传。明确授权后传 `commit: true`，可传 `hosts` 数组限定已配置的域名。网络较慢时可分批执行或调高客户端超时。卸载前执行 `codex mcp remove web-start-keys`。

仅处理已启用且未归档的 HTTPS 渠道。用当前 Windows 用户的 DPAPI 读取 ModelPort 账户，通过原站的密钥管理接口获取已有调用密钥，不创建、刷新或重置令牌。站点返回的已有调用密钥可能包含过期或停用项，读取成功不表示推理可用。登录信息只发往对应原站，不上传本地网关凭据。密钥直接传到固定的 Web Start 加密写入接口，MCP 只接收选项并返回域名、数量和状态。

Web Start 按 HTTPS 地址匹配，忽略末尾斜线和 /v1。原卡片保留名称、标签和密钥，按值去重后追加。同地址多卡、单卡超过 50 把或版本冲突时跳过。verify_required 表示未获写入确认，可安全重试。服务器沿用 API 卡片加密格式，导入接口没有明文查询、替换或删除功能。服务地址和管理员凭据须匹配本部署，其他自托管用户应先修改源码中的固定站点并重新构建。

## Web Start 管理员工具

- `list_api_cards` 按名称或主机名查询卡片和密钥数量。
- `sync_stars` 同步 GitHub Star，已取消收藏的记录在 Web Start 归档。
- `get_star_releases` 查询收藏仓库的版本及下载文件，可限定 tag 或数量。
- `reorder_items` 对同组书签或 Star 排序，未列条目保持相对顺序。
- `generate_star_notes` 可单条预览、补空缺或确认后重写指定备注，会使用站点 AI 渠道额度。

## 构建

需要已安装的 Python 3.13、uv 和 Inno Setup 7。执行 `./build.ps1 -Compiler "<ISCC.exe 路径>"`，固定输出为项目的 `artifacts/key-mcp/WebStartKeys-Setup.exe`。安装包不包含任何个人配置或密钥。
