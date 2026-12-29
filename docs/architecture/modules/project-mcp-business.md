# 项目 MCP 业务查询（#396）

本页补充 [M16 项目只读 MCP](project.md#项目只读-mcp383)。三个查询由[项目应用层](../../../api/application/project/mcp/businessQueries.ts)独立导出为 `projectMcpBusinessTools: readonly McpTool[]`。[项目统一导出](../../../api/application/project/projectMcpTools.ts)已包含本组，复用[只读工具校验](../../../api/application/project/mcp/readTool.ts)。只有通过[公共接入](../../mcp-access.md)的正式注册后，客户端才能发现它们。

## 调用链和数据边界

1. 公共 MCP 层解析令牌，验证当前账号、`project:read` 和调用权限，记录开始及结果审计。业务工具只接收公共层传入的 SessionUser。[参数契约](../../../contracts/projectMcpBusiness.ts)供 JSON Schema 和运行时校验共用，不接受额外参数或调用人身份。
2. 应用层检查项目空间开关。任务和需求还会返回计划数据，需开启项目计划。仅投影下表列出的业务信息。人员只返回 `userId` 和 `name`，无负责人时为 `null`。
3. [查询仓储](../../../db/repositories/project/projectMcpBusiness.ts)在同一 SQLite 读事务中使用 [projectScope](../../../api/repositories/accessScope.ts) 检查当前项目范围并读取对应页的关联数据。指定项目不可读或不存在时返回相同的拒绝结果，不回传任何计数。每次翻页重新校验。项目可读范围支持内部可读、受限项目获批只读和机密项目专门授权，管理员沿用现有策略。
4. 个人任务另需有效项目成员关系。旧成员记录、项目只读授权、任务分派记录均不能代替当前成员关系。主负责人或同项目协作关系命中任一即可。先过滤权限、参与和状态，再按任务分页，多角色、多需求不重复任务。
5. 不写业务表，不查询附件、原文件、图片、AI 历史或账号私密字段。公共层负责访问审计，禁止把返回的业务正文写入审计参数。

## 筛选与结果

所有主列表按 ID 倒序，返回 `items` 和 `nextCursor`。默认 20 条，`limit` 在 1 到 50 之间。继续查询时保留筛选条件，将 `nextCursor` 传入 `cursor`，返回 `null` 表示本次已读完。

| 工具 | 参数 | 结果 |
| --- | --- | --- |
| `list_my_tasks` | 可选 `projectId`、`status`、`dueFrom`、`dueTo` | 项目、任务编号与标题、关联需求、主负责人和协作人、状态、起止日、受阻原因和备注，附 `unfinished`、`overdue` |
| `list_project_requirements` | 必填 `projectId`，可按 `stage`、名称字面子串 `search` 或 `requirementId` 筛选 | 需求编号、名称、所属阶段、`completion`、`taskCount`、`tasks`、`nextTaskCursor` |
| `list_project_risks` | 必填 `projectId`，可按 `likelihood`、`status`、`ownerUserId` 筛选 | 风险编号、内容、程度、处理状态、应对措施、负责人和协作人，另有当前项目的 `counts` |

- 个人任务排除已取消和软删项。可按 `not_started`、`in_progress`、`blocked`、`done` 查询，`unfinished` 汇总前三种，`overdue` 筛选已延期。日期采用真实的 YYYY-MM-DD，按计划截止日闭区间过滤，无截止日的任务不命中日期条件。[共享日期规则](../../../domain/project/planTiming.ts)按服务端当地日历日判断，今天到期、已完成或已取消的任务均不算延期。
- 需求只认同一项目下有效的需求、关联和任务，忽略阶段行、软删及跨项目错链。一项任务有多个有效归属时分别出现在对应需求下。按全部有效任务计算[完成情况](../../../domain/project/exportMarkdown.ts)，无任务为未开始，全取消为已取消。每条需求默认展示前 5 条任务摘要，`taskLimit` 为 1 至 50。传入 `requirementId` 可看人员、起止日、受阻原因和备注。继续查看该需求的任务时使用 `taskCursor`，值来自该需求的 `nextTaskCursor`，勿混用外层游标。
- 风险程度为 `high`、`medium`、`low`。状态为 `open`、`mitigating`、`closed`，另可用 `unclosed` 包含全部未关闭记录。按[风险统计规则](../../../domain/project/riskStatus.ts)对该项目全部未删除风险统计 `total/open/mitigating/closed/unclosed`，与当前筛选和页码无关。历史未知状态计入未关闭。

## 验收与回退

[隔离集成测试](../../../tests/integration/projectMcpBusiness.test.ts)对照[预期清单](../../../tests/support/projectMcpQueries.ts)核对正式注册的 12 项项目查询，用合成账号和内存库走真实 RPC。覆盖同一项目的关联任务、甘特图、进度、风险和资料正文，以及移除成员后原令牌无法继续读取受限项目。正式注册后还需在 Codex 验证发现、跨账号可见范围、撤权、翻页和原三项查询。独立工具测试不能代替该验收。

回退时先解除公共注册及项目聚合对本批工具的引用，再撤回本批业务提交。#397 同样使用日期工具，保留共享日期提交。无需迁移或修复业务数据。
