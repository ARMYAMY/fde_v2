# 项目计划、甘特图与进度查询（#397）

[开工范围](https://github.com/ARMYAMY/fde_v2/issues/397#issuecomment-8017623234)由 Lxyand1 登记。起点为 `dev-architecture@a80889903e7d8de18713039b816d8d5cc0ccd717`，已含 #392。开发时同步 #403 合并点 `f583cb0f72b6d3081a34174d073db5e06b59903c`。

## 接入位置

[项目统一导出](../../api/application/project/projectMcpTools.ts)已包含 [planQueries.ts](../../api/application/project/mcp/planQueries.ts) 的 `projectMcpPlanTools`。专项测试从[统一测试装配](../../tests/support/projectMcpQueries.ts)加载全部 12 项查询，避免重复追加本组三项。正式开放由佳琪维护[公共名单](../../api/application/mcp/projectTools.ts)，届时移除测试替换并按 [Codex 接入步骤](../mcp-access.md)验收。

每个工具必传正整数 `projectId`，可传一个七阶段中文名 `stage`。省略阶段时按[现有七阶段](../../contracts/requirementStage.ts)顺序查询。甘特图和进度还可独立传 `startDate`、`endDate`，只能使用真实的 YYYY-MM-DD 日历日期。起日不能晚于止日，单边缺省表示该方向不限，区间包含首尾，无有效排期只在不传日期时出现。不接收身份、权限、当前日期或其他额外参数。

| 工具 | 合成入参示例 | 结果 |
| --- | --- | --- |
| `list_project_plan` | `{"projectId":12}` | `stages[].requirements[].taskIds` 关联顶层 `tasks`。全项目另列计划中的自定义 `phases` 和未关联有效需求的 `unlinkedTaskIds`。 |
| `get_project_gantt` | `{"projectId":12,"stage":"程序开发","startDate":"2026-12-01","endDate":"2026-12-07"}` | `rows` 给出需求 id、code、title、stage、status、startDate、endDate 和 taskIds。按 ID 查 `tasks` 可还原整条排期。两条有效排期中较晚的开始日不晚于较早的结束日即有重叠。 |
| `get_project_progress` | `{"projectId":12,"stage":"软件测试"}` | `summary` 为选中范围的总计，`stages` 为分阶段统计，`overdueTasks` 和 `unscheduledTasks` 分别为延期及无有效排期的任务。 |

## 如何核对结果

- 项目的 `stageId/stageName` 取项目档案。`currentPhase` 沿用 [projectPlan.list](../../api/routers/projectPlan.ts) 的当前计划阶段，不用时间推断。七个业务阶段按需求的 stage 归组，保留空组。每个阶段的 `startDate/endDate` 为任务有效排期范围。计划的 `calendarStartDate` 对应[日历](../../src/components/project/fusion/PlanModel.ts)中首需求首任务的起始标记，两者可以不同。
- [日期校验](../../domain/project/planDates.ts)拒绝残缺、倒序、虚假日期参与排期。无有效排期的任务返回空日期、`scheduled=false`，异常旧值另有 `invalidSchedule=true`。与 [#396 共享](../../domain/project/planTiming.ts)服务器本地日 `asOfDate`，按有效截止日严格早于当天且未完成、未取消判延期。到期当天不延期。已完成但未排期的任务仍可识别。
- [甘特图](../../src/components/project/fusion/RequirementGantt.tsx)以全部关联任务计算需求条。混合状态排除取消任务的日期，全取消保留虚线条及其有效范围。先算出完整条，再按区间相交筛选，不剪短或丢弃条内其他关联。每阶段直接调用 [#392 的比较器](../../domain/project/requirementOrder.ts)，无日期置后。空需求为未开始。
- 进度按任务排期相交筛选，有日期条件时只统计至少一个时间条有效任务相交的需求。混合状态下仅取消任务命中时只计取消数，不能把其他日期的完成情况带进来。需求完成状态始终按全部子任务判定。`requirementPercent` 取阶段内完成需求占比，空组为 0。`overallProgress` 使用[工作台进度函数](../../api/services/projectPlan.ts)计算有效任务的平均进度。已取消任务保留明细及单独计数，排除在任务总数、进度、延期和待排期清单之外。`unassigned` 指尚未完成且未指定负责人的任务。
- 软删任务、软删需求和无效关联不参与统计。没有父阶段的任务保留，挂在已删除、跨项目或不存在的父阶段下的任务按工作台列表排除。删除需求后仍有效的独立任务只计全项目。历史多挂保留各需求关联，在同一阶段和项目合计中均按任务 ID 去重，不能简单相加各阶段任务数。

## 权限、架构与验证

本轮功能开发需同步按本文整理架构，要求持续生效。依据项目站 AGENTS.md 转载的 `C:/Users/Lxyand/Downloads/功能开发随同架构重构-Codex执行要求.md` 处理本次实际链路。

[严格契约](../../contracts/projectMcpPlan.ts)同时提供工具发现和参数校验。公共层处理令牌、`project:read`、注册器与操作审计。应用层只取认证用户并校验项目空间和项目计划开关。[项目仓储](../../db/repositories/project/projectMcpPlan.ts)在一个读事务中复核 `projectScope`，校验项目、任务、需求和关联的归属与有效性，不存在和不可见统一拒绝。[纯规则](../../domain/project/projectMcpPlan.ts)只处理普通数据，不依赖数据库、前端或网络。查询不写项目数据，沿用公共层的令牌使用时间和审计记录。不迁移历史路由、页面或写入逻辑。

[单测](../../tests/unit/projectMcpPlan.test.ts)核对日期、时间轴、排序和异常数据。[专项集成测试](../../tests/integration/projectMcpPlan.test.ts)使用隔离合成库、真实 PAT、RPC 和工作台操作，核对状态变化、权限撤销与数据隔离。以 PR 最新候选的隔离 CI 为准。正式接入后还需两位合成用户在 Codex 中分别验证发现、阶段查询、改期后重查及撤权。回退先撤下三个新增注册与聚合，再撤销专属改动，保留 #396 共用规则、原工具、业务记录和审计，无需数据迁移。
