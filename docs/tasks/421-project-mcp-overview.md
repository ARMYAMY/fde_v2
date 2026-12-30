# 项目 MCP 阶段、状态、总览和关键事项

[Issue #421](https://github.com/ARMYAMY/fde_v2/issues/421) 由 Lxyand1 负责。本轮经用户授权提前隔离开发。开工核对时尚无评分评论，[#367 的公共接口协调](https://github.com/ARMYAMY/fde_v2/issues/367#issuecomment-8180201224)及两名授权成员的查询验收尚待完成。初版在本地登记。后续授权仅增加草稿 PR 和隔离 CI 送测，未开放写入或注册工具。

- 分支 `codex/lxyand1-421-mcp-overview`，独立工作树从 `origin/dev-architecture` 的 `73934d739239b74e780f918eef45c358c0ee098c` 建立，包含 [#426](https://github.com/ARMYAMY/fde_v2/pull/426) 的十二项只读注册。
- 首先纳入工作台 1 的原始共享提交 `48e79d049109525d156a5e9d42439348c3684b4d`。其中 `api/application/project/mcp/writeTool.ts` 和 `tests/unit/projectMcpWriteTool.test.ts` 由工作台 1 维护。#422、#423、#424 独立开发。最终聚合、项目版本和阶段字典查询的协调归工作台 1。
- 权限类在途 [#344](https://github.com/ARMYAMY/fde_v2/pull/344) 涉及项目读取规则，[#343](https://github.com/ARMYAMY/fde_v2/pull/343) 涉及授权撤销。沿用 `projectScope`、`canEditProject`、`canManageProject`，不改其实现。整合时复核只读授权、撤权和机密项目。未变动公共 MCP 入口、令牌、十二项查询、共享类型、初始化、迁移或 CI。

## 入口和参数

[projectWrites.ts](../../api/application/project/mcp/projectWrites.ts) 独立导出 `projectMcpOverviewWriteTools` 和 `projectMcpKeyItemReadTools`。五项写入声明 `project:write`，均传正整数 `projectId` 和一次操作一个 UUID 的 `operationId`。只读工具声明 `project:read`。输入拒绝额外字段，操作者只取公共认证身份。

| 工具 | 其他参数与语义 |
| --- | --- |
| `change_project_stage` | 项目 `expectedVersion`、`reason` 和 `stageId`。核对项目或商机的真实字典，传 null 清空。 |
| `change_project_status` | 项目 `expectedVersion`、`reason` 和 `status`。仅项目负责人或管理员可操作。支持 active、on_hold、completed、blocked。仅进行中可标记受阻，active 可解除受阻。 |
| `update_project_overview` | 项目 `expectedVersion`，另选 background、objective、scope、acceptance 至少一项，每项至多 500 字。省略保留，null 清空。 |
| `create_project_key_item` | `text` 最多 200 字。以操作 UUID 作为稳定 key，新增不要求项目版本。 |
| `update_project_key_item` | `key`、`text` 和事项自身的 `expectedVersion`。 |
| `list_project_key_items` | 只传 `projectId`。同一快照返回 projectId、projectVersion 和未删除事项的 key、text、version。 |

阶段和状态理由去除首尾空白后限 1 至 500 字。除状态需管理权，其余写入要求编辑权。写入返回 ok、projectId、operationId 和 result。result 含 action、actorId、savedAt、受影响字段及版本的 before 和 after、原操作 projectVersion、当前 currentProjectVersion 和 replayed。重放保留原结果，后续值应重新查询。冲突返回 CONFLICT，禁止擅自换版本重试。

## 共用链路与风险

- [overviewOperations.ts](../../api/application/project/mcp/overviewOperations.ts) 在写事务内重查账号、角色、项目范围和操作权限后才读回执。总览只组装四个允许字段，禁止创建或删除项目、改名、修改成员、权限和架构。关键事项列表不会触发阶段字典的默认写入。
- 原工作台通过 `api/services/projectService.ts` 和 `api/application/project/` 下的 `catalog.ts`、`updateProject.ts`、`keyItems.ts` 共用事务内操作。[overviewChanges.ts](../../api/application/project/overviewChanges.ts) 编排阶段、状态、受阻、历史和事件。原创建的字典校验、转换和归档的通用状态保存、事项删除的事务适配仍供工作台使用，未向 MCP 增加这些操作。无关路由和其他旧服务未迁移。
- [纯规则](../../domain/project/overviewChanges.ts) 处理状态字段及回执投影。[请求摘要](../../api/core/project/overviewOperation.ts) 按操作和规范化后的平铺参数计算，包含原版本。[事务仓储](../../db/repositories/project/overviewStore.ts) 持有真实 SQLite 事务，[事项仓储](../../db/repositories/project/keyItemsRepository.ts) 支持同一事务读取。首次写入先取得写锁，项目和事项分别校验各自版本。项目修订、实际变更、适用的状态历史、审计和 Outbox 同事务提交。相同状态仅保留审计回执。
- 操作 UUID 与身份、项目和请求绑定。复用已有业务审计保存回执，响应丢失后按原请求核对。跨账号、跨项目、同号异参、已删除事项、仅命中工作台旧事项而缺少回执时拒绝。回执查询依赖审计保留且无专用索引，正式启用前需评估保留期与大表写锁耗时。公共层的令牌撤销复查、是否同时需要读权限、审计编号与业务 UUID 的分工及错误返回仍待确认。

## 验证及回退

[专项测试](../../tests/integration/projectMcpOverviewWrites.test.ts) 以合成 SQLite 数据覆盖权限边界、账号状态、工作台跨成员回读、阶段切换、部分更新、版本竞争、重试、删除后重放和末端失败回滚。本地仅做静态核查。类型、业务用例、覆盖率和构建以草稿 PR 中对应版本的 GitHub 隔离 CI 记录为准。真实 MCP 发现、同令牌撤销及双账号联验待公共层确认。未授权合并到开发分支或部署。

现阶段保持未注册即可阻止外部调用。后续若需回退，通过常规反向提交撤销本单的业务改动，保留其他分支依赖的共享封装、已保存的业务数据和历史审计，无数据库回退脚本。
