# #402 · 通过 Codex 保存项目资料原件

[确认的接口和分工](https://github.com/ARMYAMY/fde_v2/issues/402#issuecomment-8023385537) · [公共接入](../mcp-access.md) · [原件下载](../architecture/modules/project.md#资料库原文件授权下载276)

本提交提供项目业务处理函数和本地 stdio 助手，供隔离联调。公共白名单、路由、实际请求分发和助手分发另行确认。工作台 1 统一汇总项目工具，佳琪维护公共接口，工作台 6 负责本单。禁止用真实客户资料做联调。

## 入口与权限

- [独立工具](../../api/application/project/mcp/libraryDownloadTools.ts) 导出 `projectMcpDownloadTools`。`download_project_file` 只收 `{projectId, sourceDocumentId}` 两个正整数，与 #401 同一资料身份。[协议](../../contracts/projectMcpDownload.ts) 严格拒绝其他输入。旧的两参执行方式没有可信上下文，下载必定拒绝。公共注册时须显式放行，保留报价和原有查询。
- [申请与核销](../../api/application/project/mcp/libraryTransfer.ts) 接受公共层的只读 `SessionUser` 和 `DownloadContext`。`tokenId` 来自认证主体，`operationId` 来自本次公共审计 started 记录。`revalidateProjectRead()` 必须重新校验同一 PAT、账号和当前 `project:read`，返回最新用户，失效抛 `UNAUTHORIZED`，缺范围抛 `FORBIDDEN`。两次请求各自构造上下文。禁止通过业务参数传身份、凭据或路径。
- `requestLibraryDownload(user, input, ctx)` 只返回 `status: "issued"`、两个业务 ID、版本、原名、字节数、SHA-256、票据及 UTC 到期时间。`redeemLibraryDownload(user, {ticket}, ctx, signal)` 成功返回 `bytes, fileName, fileSize, sha256, version, finish`。两者都要求项目空间开启、项目可读、`canReadRaw`、资料归属正确且有效。#344 的工作台单件授权不会放宽 MCP 权限。
- [原件仓储](../../db/repositories/project/libraryDownload.ts) 加读已有 version。申请只读元数据，取件复用 [downloadLibraryOriginal](../../api/application/project/libraryDownload.ts) 和原件读取器。读前读后重查权限和[版本快照](../../domain/project/libraryTransfer.ts)。回收再恢复、成员退出再加入、改名或项目版本变动须重申，部分无关项目变动也会让旧票失效。历史资料无可信原名、长度或摘要时拒绝，不改原工作台兼容处理。不解析文件、不改资料或业务版本。
- [票据](../../api/core/project/libraryTransferTickets.ts) 由 32 个随机字节生成，只索引摘要。绑定账号、令牌记录、项目和资料 ID、项目版本、成员记录、资料版本、原名、存储键、字节数和摘要。领取须在 60 秒内开始，匹配后同步移除，失败亦不退票。其他主体不能抢占。上限每令牌 4 张、每进程 512 张，同时传输每用户 1 份、每进程 2 份。进程重启后失效。必须先由家韵确认两个请求能固定到同一进程。若不能，需另行协调共享原子核销方案，不能直接开放。
- [项目审计](../../db/repositories/project/libraryTransferAudit.ts) 在短事务写入现有审计表，来源 agent，关联申请和领取操作号。签发和交付前审计写入失败时阻断。未知票据或主体不匹配只由公共入口留拒绝记录。公共层须记录两次请求各自的开始和结果。不要记录明文凭据、票据、摘要、原件正文、路径、名称、请求体或原始错误。

## 公共路由交接

1. 由佳琪挂载同源 `POST /api/mcp/project-files/redeem`。只接受 Bearer 认证，额外查 `project:read`，拒绝查询参数、范围请求和跨源跳转。按实际字节限 1 KiB，解析前拒绝重复键，JSON 仅含 `ticket`。不得把 JSON 交给普通报价包装器。
2. 成功后输出完整字节和 `application/octet-stream`，带 `Content-Disposition: attachment; filename*=UTF-8''…`、`Content-Length`、`X-File-Size`、`X-File-SHA256`、`X-File-Version`、`Cache-Control: private, no-store, no-transform`、`X-Content-Type-Options: nosniff`。不得压缩改写原件。按约定区分 400、401、403、409、412、429 与 5xx，不回显底层异常。
3. 读取取消时由项目侧等 I/O 结束后释放配额。返回文件后由路由接手，绑定传输结束、取消和异常信号，并在绑定后检查是否已经断开。按实际观测调一次 `finish("server_finished" | "stream_closed" | "cancelled" | "failed")`。构造响应失败也要收尾。代理交付与本地保存另验，不能将 HTTP 200 当作保存回执。

## 本地助手联调

使用 Node 20+，入口为 [index.mjs](../../scripts/project-mcp-download/index.mjs)，同目录的三个运行模块须一起保留。仅在获授权的测试电脑运行，环境变量由用户在可信环境中配置，禁止把 PAT 写入仓库、聊天、命令行参数或分发包。`FDE_MCP_ORIGIN` 是受信站点的 HTTPS 源，不含路径。个人令牌暂沿用 `FDE_QUOTE_TOKEN`，正式接入和分发由佳琪与家韵确认。

下面是[本地 MCP 配置示例](https://developers.openai.com/codex/mcp/)。使用本机已核实的绝对路径。已有远程服务中仅将 `download_project_file` 加入该服务的 `disabled_tools`，其他工具保持原样。避免直接把远端申请结果展示给模型。

```toml
[mcp_servers.fde_project_download]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\approved-tools\project-mcp-download\index.mjs']
env_vars = ["FDE_MCP_ORIGIN", "FDE_QUOTE_TOKEN", "FDE_MCP_DOWNLOAD_DIR"]
enabled_tools = ["download_project_file"]
tool_timeout_sec = 450
```

- 可选的 `FDE_MCP_DOWNLOAD_DIR` 只能由用户在助手环境中明确设置为本机已有的可信绝对目录。未设置时通过 [MCP 表单](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) 询问。不支持表单时提示用户指定目录后再试。没有默认下载位置，用户可取消。绝不通过工具参数提供路径或令牌。
- [本地助手](../../scripts/project-mcp-download/assistant.mjs) 只在确认保存后返回 `saved`、文件名、字节数和 SHA-256。[传输](../../scripts/project-mcp-download/transfer.mjs) 对指定源先经 `/api/mcp/rpc` 握手和申请，再独立认证取件，拒绝跳转、分片、版本或长度及摘要不符。连接和空闲超时 30 秒，总时限 5 分钟。重试须再次调用工具，重新申请，不自动拼接或复用旧票。
- [保存](../../scripts/project-mcp-download/save.mjs) 对单份文件限制 50 MiB，保留合法原名与扩展名，拒绝路径、链接目录和不安全名称。在同一目录独占创建临时文件，分块写入后回读校验。通过硬链接以不覆盖方式发布，目录需由用户独占管理且文件系统支持硬链接。重名时用户确认另存建议名或取消，不直接替换目标。不支持表单时重名取消。清理异常请用户本地核对，不自动删替换后的文件。

## 验证与回退

[集成测试](../../tests/integration/projectMcpDownload.test.ts) 使用独立合成库、附件与令牌，覆盖 16 种格式、50 MiB、读取时变化、撤权再授权、回收恢复、并发和审计失败。测试适配器将项目函数接到助手做实际文件核对。另有[票据](../../tests/unit/libraryTransferTickets.test.ts)、[表单](../../tests/unit/projectMcpAssistant.test.ts)、[传输](../../tests/unit/projectMcpTransfer.test.ts)与[本地保存](../../tests/unit/projectMcpSave.test.ts)测试。正式测试走隔离 CI。

开放前由授权人员用隔离账号和中文小文件串起已注册的真实 RPC、同源 HTTPS、代理、客户端询问和落盘摘要，验证同名另存、跨账号拒绝、断网重申和回收失效。再测全格式、上限及工作台下载预览。高风险变更需非作者专项复核。停用时撤白名单及路由、清空进程内票据、停用助手，保留原件和审计。代码回退使用反向提交，无新增依赖、数据库升级或数据回填。
