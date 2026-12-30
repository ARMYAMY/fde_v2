# #423 项目 MCP 风险写入（隔离开发）

[Lxyand1 负责的需求](https://github.com/ARMYAMY/fde_v2/issues/423)在开工核对时尚无评论或预评分。本轮提前开发项目侧业务及专项测试，仅通过草稿 PR 送测。查询业务验收、公共写入协议、授权与正式注册均待完成。工作树使用独立分支 `codex/lxyand1-423-project-mcp-risk-writes`，基线为 `origin/dev-architecture` 的 `73934d739239b74e780f918eef45c358c0ee098c`（#426）。

## 项目侧契约

[工具定义](../../api/application/project/mcp/riskWrites.ts)独立导出 `projectMcpRiskWriteTools: readonly McpTool[]`。四项都声明 `project:write`。每项必传正整数 `projectId` 和业务 UUID `operationId`。每次新意图用新 UUID，原请求重试保留原版本、原参数与原编号。操作者只取认证身份，额外字段会被拒绝。

| 工具 | 其他必填参数 | 可选参数与行为 |
| --- | --- | --- |
| `create_project_risk` | `expectedProjectVersion`、`description` | `likelihood` 默认 medium，`mitigation`、`ownerUserId` 默认空。新风险为 open。普通成员要继续编辑需在新增时指定本人，指定其他成员需要管理权限。 |
| `update_project_risk` | `riskId`、`expectedVersion` | `description`、`likelihood`、`mitigation` 至少一项。只写提供的字段。要求可编辑且为主负责人或项目管理者。 |
| `assign_project_risk_members` | `riskId`、`expectedVersion`、`ownerUserId`、`collaboratorIds` | 仅管理者可整体替换分工。主负责人用 null 清空，协作名单用空数组清空，最多 500 项。 |
| `update_project_risk_status` | `riskId`、`expectedVersion`、`status` | 仅管理者可改为 open、mitigating 或 closed。`note` 同步写入应对，省略或 null 沿用原措施。 |

沿用[编辑契约](../../contracts/riskEditing.ts)的 high、medium、low 和 5000 字上限，描述去空白后不能为空。[状态契约](../../contracts/riskStatus.ts)的 note 上限为 1000。关闭时检查最终措施，已关闭记录单独改措施也不能清空。[人员规则](../../domain/project/riskPeople.ts)统一去重、互斥和资格，新增或换角色要求账号有效且当前在项目中，历史失效成员仅可保留原角色或移除。

一个调用只对应一个原业务动作。新增可同时带主负责人和措施，混入协作名单或处理状态时整次拒绝。完整登记可依次新增、分配人员、变更状态，每步分别使用新操作号和上一步返回的版本，各步独立提交。后一步失败要明确前一步已保存，只核对失败步骤，禁止将多次调用报告成一次全部成功。

成功外层为 `{ok, projectId, operationId, result}`。result 返回 `riskId`、`code`、`version`、`projectVersion`、`description`、`likelihood`、`status`、`mitigation`、`ownerUserId`、`collaboratorIds`、`counts`、`replayed`。重放命中时 `replayed=true`，字段反映当前授权范围内的最新结果。统计覆盖项目全部有效风险，含 total、open、mitigating、closed、unclosed，历史未知状态仍算未关闭。失败抛出错误，冲突后须重新核对，不能自动替换旧版本。

## 本次整理的链路

- M16 复用工作台1 提供的 `api/application/project/mcp/writeTool.ts`，已快进纳入原始共享提交 `48e79d049109525d156a5e9d42439348c3684b4d`，包含[共享封装测试](../../tests/unit/projectMcpWriteTool.test.ts)。工作台1 负责公共参数、错误与结果封装、后续聚合。#421、#422、#424 的业务文件各自独立。
- M08 [新增与编辑](../../api/application/project/riskOperations.ts)、[人员分配](../../api/application/project/riskPeople.ts)、[状态变更](../../api/application/project/riskStatus.ts)提取同一事务内可复用的业务操作。原工作台入口保留参数和返回结构。每次调用检查项目空间和记忆写入开关，事务中按[现有权限](../../api/application/project/riskAccess.ts)重读账号、项目和对象，检查项目归属及软删除，先鉴权再查回执。
- [事务仓储](../../db/repositories/project-risk/riskEditingRepository.ts)持有同步 IMMEDIATE 事务。[人员仓储](../../db/repositories/project-risk/riskPeople.ts)复用风险版本条件更新并回读实际名单。名单不符会回滚。[统计仓储](../../db/repositories/project-risk/riskQueries.ts)从同一事务读取有效状态，沿用[风险统计和关闭规则](../../domain/project/riskStatus.ts)，与概览和 [#396](../architecture/modules/project-mcp-business.md) 的口径一致。
- [原回执键](../../api/core/project/riskOperationKey.ts)按项目、账号、操作号隔离，指纹绑定动作和业务参数。人员写入也复用这一机制，旧网页人员表单仍按风险版本生成事件键。沿用 `writeMemoryChange` 同事务提交项目修订、业务审计、事件和 Outbox，重试不重复写入。不调整公共 MCP 审计、令牌、12 个查询、成员关系、附件、删除入口、库表、迁移或 CI。

## 验证、整合与回退

[专项测试](../../tests/integration/projectMcpRiskWrites.test.ts)使用合成账号和独立内存数据库。只读令牌经过真实注册器验证拒绝和审计，写入正例直接调用项目侧工具。对照第二账号的 #396 查询、工作台列表及项目概览，覆盖同版本竞争、重放、撤权、跨项目、机密项目、关闭约束、遗漏协作人、Outbox 故障和旧人员入口。并发用例覆盖同连接竞争请求，不覆盖多进程锁争抢。

开工核对在途 PR，#343、#344 涉及项目访问范围，#419 涉及账号权限，#375 涉及联合采纳。未发现这些 PR 直接改动本单文件。合入前需在最新候选复核 `projectScope`、成员资格、只读授权、撤权和采纳兼容。预计按权限与数据写入高风险范围复核。

本地仅静态检查。草稿 PR 自动检查会跳过，使用任务分支手动触发完整 GitHub 隔离 CI，核对被测树和 PR 候选树，覆盖专项、原风险编辑、人员、状态、删除、MCP 查询、架构和构建。按 [#367 协调评论](https://github.com/ARMYAMY/fde_v2/issues/367#issuecomment-8180201224)等待确认写入授权、调用中撤权复核与失败回执。现有查询未提供所需版本，首次写入和冲突后取版本的接口由协调人确认。正式 Codex 联验另记。

当前没有正式写入入口。回退时撤回本单工具及相关应用和仓储增量，保留工作台1 的共同依赖、原人员事件键及全部已有风险、审计和回执。无需迁移或清库。
