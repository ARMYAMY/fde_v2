# #422 项目需求写入工具（本地隔离开发）

[Issue #422](https://github.com/ARMYAMY/fde_v2/issues/422) 由 Lxyand1（工作台3）负责。开工基线为 `origin/dev-architecture@73934d739239b74e780f918eef45c358c0ee098c`，项目写入封装来自工作台1的本地提交 `48e79d049109525d156a5e9d42439348c3684b4d`。#426 已注册 12 项查询。开工时 #422 尚无预评分，查询链路实际业务验收、[公共写入协议](https://github.com/ARMYAMY/fde_v2/issues/367)和正式授权均未完成。

## 边界与调用链

- [M16 项目侧适配](../../api/application/project/mcp/requirementWrites.ts) 独立导出 `projectMcpRequirementWriteTools: readonly McpTool[]`。复用工作台1的 [projectWriteTool](../../api/application/project/mcp/writeTool.ts) 校验项目开关、可信会话身份、严格参数和统一返回结构。本单另校验项目记忆写入开关。
- [M08 需求应用层](../../api/application/project/requirements.ts) 复用 #321 手动创建、编辑、[变更权限](../../domain/project/manualRequirements.ts)和[非阻断同名提醒](../../domain/project/requirementTitles.ts)。[操作回执](../../api/application/project/requirementOperation.ts)在[需求仓储](../../db/repositories/project/requirements.ts)的同一 IMMEDIATE 事务里读取和核验。原工作台入口不传业务操作标识，继续使用原行为和返回结构。
- 不接入查询数组、正式注册表、令牌签发或设置页面。公共注册器仍拒绝 `project:write`。未调整任务、删除、资料、风险、其他项目字段、数据库结构和 CI。开工核对的开放 PR 中，#344、#343 涉及只读权限，#375 涉及知识包，未接管这些链路。公共聚合及模块导航由工作台1协调。

## 受理的业务参数

两项工具均要求正整数 `projectId`、同一业务意图重试时复用的 UUID `operationId`、开始编辑时读取的非负整数 `expectedProjectVersion`。不接收操作者、来源、审批状态、优先级或任务关联参数。

| 工具 | 其他参数 | 规则 |
| --- | --- | --- |
| `create_project_requirement` | 必填 `title`、`stage` | 首次插入即采用所选阶段、默认中优先级和 confirmed。创建人、确认人及时间对应同一次操作，无来源、说明或审批要求。 |
| `update_project_requirement` | 必填 `requirementId`、`expectedVersion`，`title`、`stage` 至少一个，可选 `changeReason` | 仅按原需求编号更新指定字段。未改变的名称及阶段不会生成空修订。手动需求免原因，AI 来源及历史不明的正式需求沿用管理权限和原因要求。 |

名称去除首尾空白后为 1 至 200 字符，阶段取[七个正式值](../../contracts/requirementStage.ts)，可选原因最多 1000 字符。成功外层为 `{ok: true, projectId, operationId, result}`，结果仅含 `requirementId, code, title, stage, status, version, projectVersion, duplicateCodes, replayed`。需求编号来自入库结果。同名只提示，不阻止保存。纯阶段更新不查重。

## 权限、并发和恢复

1. 每次调用都在写锁内重查账号、项目可见范围及当前编辑权限。修改仅在指定项目下定位存活需求，按真实来源复核原因与权限，包括重试。使用原有业务审计、修订、项目事件及发件箱。创建事件的 `requirement:{id}:v0` 唯一键与手动来源保持不变，事件元数据和审计变更后快照以 `channel=mcp` 标明入口。
2. 同一项目、账号和操作 UUID 定位业务事件。专用批次键使用摘要，事件元数据仅追加渠道、请求摘要和已保存项目版本，不写入令牌、明文 UUID 或第二份请求正文。公共请求审计编号与业务 UUID 分开。只有已授权、参数与版本均匹配的重试可以回读同一结果。目标已删除或已变化时拒绝再写。
3. `replayed=true` 表示此前已保存，`projectVersion` 是当时保存后的项目版本，不代表项目仍处于该版本。名称提示按当前有效记录重新核对，不返回已移除的同名项。新操作必须基于重新核对的业务数据。无回执时按传入版本校验，过期即拒绝，不自行刷新后重提。写入后在事务内核对事件、操作者、对象与项目版本，无法确认即回滚。
4. `get_project` 未返回项目版本，`list_project_requirements` 未返回需求版本。工作台1需协调版本来源、统一聚合和错误协议。公共负责人确认授权范围、令牌撤权复查及审计衔接后，才能另行安排正式注册与实际 Codex 验收。

## 验证与回退

[专项测试](../../tests/integration/projectMcpRequirementWrites.test.ts)直接执行独立工具，使用合成用户和内存数据库。另核对正式名单未包含写工具、公共注册器拒绝只读调用。覆盖重复、撤权、同名、双版本、阶段和计划读回、任务及证据保留、AI 规则、回执缺失和事务失败。正式测试与构建待获准推送后在 GitHub 隔离 CI 进行，客户端联验单独记录。

本轮回退仅撤回本单文件及需求应用与仓储的局部修改，保留工作台1的共用提交。未来若已接入，先关闭对应授权和注册，再撤回适配及业务改动。无需迁移，保留已保存的需求、关联、修订和审计。
