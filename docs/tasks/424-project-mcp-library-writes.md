# #424 项目 MCP 资料维护的隔离开发记录

[Issue #424](https://github.com/ARMYAMY/fde_v2/issues/424) 由 Lxyand1 提前开发。预评分和查询业务验收仍待完成。公共写入和上传传输分别在 [#367](https://github.com/ARMYAMY/fde_v2/issues/367) 与 [#424](https://github.com/ARMYAMY/fde_v2/issues/424) 协调。当前没有正式写入入口。

- 开发分支为 `codex/lxyand1-424-mcp-library-writes`，取自 `origin/dev-architecture` 的 `73934d739239b74e780f918eef45c358c0ee098c`。
- 经授权仅在该分支本地快进至 `48e79d049109525d156a5e9d42439348c3684b4d`。工作台 1 维护 [写入封装](../../api/application/project/mcp/writeTool.ts) 及其单测，后续负责聚合。#421、#422、#423 业务工具独立交付。
- [#344](https://github.com/ARMYAMY/fde_v2/pull/344) 涉及资料读取授权。整合时保留其只读访问规则，写入仍检查当前有效成员及编辑权限。#402 下载助手、公共注册、认证、令牌、查询工具、数据库结构及 CI 均保持原样。

## 改名及调阶段

[独立工具](../../api/application/project/mcp/libraryWrites.ts) 导出 `projectMcpLibraryWriteTools`，仅含 `update_project_file_metadata`，声明 `project:write`。参数示例使用合成编号。

```json
{
  "projectId": 42,
  "sourceDocumentId": 7,
  "operationId": "50c38ffa-f789-4454-91fc-62092e3745f9",
  "expectedProjectVersion": 8,
  "expectedVersion": 2,
  "title": "交付说明",
  "materialStage": "软件测试"
}
```

名称和阶段至少给一个。工作台 1 还需协调写入前如何获取项目版本和资料行版本。禁止用正文分段版本替代、猜测版本或在冲突后使用新版本盲重试。

[资料更新用例](../../api/application/project/libraryMetadata.ts) 和 [仓储](../../db/repositories/project/libraryMetadata.ts) 在同一立即事务内限定项目、有效文件、当前账号、角色和编辑权限。复用 #268 的命名、重名和阶段规则。重名检查只读取有效资料的编号和名称。保留资料编号、原文件名、原件和业务关联。工作台和 #401 后续读取同一份已提交记录，无需维护另一份列表或统计。

操作编号与操作者绑定，原请求字段按固定顺序[计算摘要](../../api/core/project/libraryWriteIdentity.ts)。资料更新、项目版本、审计、事件和 Outbox 同时提交。复用 `source.updated` 事件核对重试，不增加第二条业务事件。相同操作丢响应后，仍有权限且资料仍处于本次保存版本时返回当前字段并标明 `replayed`。改参、后续修改或无回执的旧版本均拒绝。网页更新继续使用原事件键及返回值。

## 受控交付后的上传与回读

[上传应用入口](../../api/application/project/mcp/libraryUpload.ts) 提供 `uploadProjectFile(user, intent, file, delivery)` 和 `readProjectFileUpload(user, intent, delivery)`。这两个函数供将来的受信适配层使用。未导出 `upload_project_file`，未新增 HTTP 路由。

| 来源 | 本地约定 |
| --- | --- |
| 业务意图 | 项目编号、操作 UUID、项目期望版本、所属阶段。首次生成的 UTC 时间 `occurredAt` 在重试时保持不变 |
| 受控交付 | `fileName`、`fileSize`、`sha256` 和指定的单个 `File`。传输方案待确认。原件、本地路径、票据和凭据均不得进入模型参数 |
| 受信认证 | 同一账号和令牌编号、同步复核当前 `project:write` 的回调、可选取消信号。回调须在事务内可同步执行，不发网络请求。公共层负责真实授权与失效检查 |
| 结果 | 成功返回操作与项目编号、资料编号、当前名称、大小、阶段、资料和项目版本、原操作是否命中同内容去重。无正文、路径、令牌或存储键 |

[保存](../../api/application/project/libraryUpload.ts) 复用 #274 的原件签名、大小与存储校验，额外核对交付声明和真实字节。支持 PDF、DOCX、DOC、MD、TXT、PPTX、PPT、XLSX、XLS、HTML、PNG、JPG、JPEG、WEBP、MP3 和 ZIP。沿用单件 50 MiB、总容量 100 GiB 及现有余量规则。文件写入在事务外，[登记事务](../../db/repositories/project/libraryUpload.ts) 内重新核对授权、账号和成员资格，再复用原有去重、版本、容量、审计和回执。登记前中断或失败走原件补偿路径。网页上传和知识采纳无需传入额外授权参数。

[上传回执](../../api/application/project/libraryUploadOperation.ts) 绑定账号、令牌编号、项目、版本、阶段、时间、名称、大小和原件摘要。重试沿用原操作和参数。未查到回执返回 `null`，处理中为 `pending`，均不能据此新建资料。失败为 `failed`，使用原请求重新交付。已保存为 `saved`，回读和重放均验证原件并再次复核权限。相同内容使用新编号时沿用原资料，不覆盖名称或阶段。长期挂起不自动接管，进程异常后的处理和跨令牌恢复策略仍需与公共负责人确认。

## 验证与回退

[资料编辑专项](../../tests/integration/projectMcpLibraryWrites.test.ts) 与 [上传专项](../../tests/integration/projectMcpLibraryUpload.test.ts) 使用合成账号、内存 SQLite 和隔离目录。覆盖公共注册拒绝、双版本冲突、重名、原件及关联、16 格式跨成员下载比对、上传后改名换阶段再回读、容量、撤权、中断、并发、丢响应、损坏原件及事务回滚。

本地仅静态检查。草稿 PR 获准送测，在隔离 CI 中核对本单、#268、#274、#275、#401、#402 及知识采纳兼容行为。实际被测版本、检查结果与未覆盖项记录在 PR。公共授权及真实 Codex 客户端联调仍待开展。公共方案确认前保持未注册。回退仅撤下 #424 适配与可选检查，保留工作台 1 的共享提交、已有原件、资料记录、历史事件、审计及回执。无需数据库迁移。
