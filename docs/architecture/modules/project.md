# 项目管理模块

### #325 同一需求内的任务顺序

需求卡片用 [拖动交互](../../../src/features/project/requirements/taskDrag.ts) 和 [保存队列](../../../src/features/project/requirements/useTaskOrder.ts) 调整展示顺序。约束见 [排序契约](../../../contracts/taskOrder.ts) 与 [纯规则](../../../domain/project/taskOrder.ts)。仅需求卡片读取 projectPlan.list 的 taskOrders，日历与甘特仍使用原计划顺序。

projectPlan.reorderTasks 委托 [排序用例](../../../api/application/project/taskOrder.ts) 和 [仓储](../../../db/repositories/project-plan/taskOrder.ts)。在 IMMEDIATE 事务内核对账号、编辑权限、项目及需求范围、唯一归属、版本和完整排列，再由 writeMemoryChange 同步写入项目修订、审计、事件及 Outbox。每条需求最后一条 project_plan.tasks_reordered 事件记录有序关联 ID。关联删除后自动退出，新关联按任务 ID 追加。版本绑定事件及有效关联，重放校验操作者、操作 ID 和原请求内容。保留这些事件是恢复手动顺序的必要条件。

拖动开始时固定预期操作者。服务端以登录态鉴权并比对发起人，重放还需比对原关联集合。队列逐笔保留已确认顺序，账号切换后停止后续提交。长列表以吸顶栏下缘为可见区域上界，顶栏不能接收落点。

接纳排序回执前，若缓存仍为本次提交的起始版本，取消该项目仍在途的计划列表读取。再次核对账号和版本后更新对应需求，避免迟到的旧列表覆盖已确认的顺序，也保留已经读到的新版本。列表回读失败时提示刷新核对。项目版本单独回读，只有最新一轮能更新编辑保护。回读失败时可在需求页重试，确认前暂停排期编辑、新增任务等依赖版本的操作，仍可连续拖动。

[编辑保护](../../../src/features/project/requirements/useTaskOrderGuard.ts)按账号和项目保存在当前会话的 QueryClient 内存中。切换页签时，需求页重建仍能读到在途保存次数、回读序号和版本未确认标记。原请求结束时只更新同一会话的保护状态，退出登录清空。这里不存放任务顺序。

无数据库结构改动。无历史顺序的任务按 ID 展示，回退旧客户端仍可按 ID 查看。验证见 [集成测试](../../../tests/integration/taskOrder.test.ts) 与 [浏览器测试](../../../tests/e2e/task-order.spec.ts)。

负责商机／项目列表与详情、成员、阶段、状态和基础信息；资料／AI、需求计划和交付属于关联子模块，修改时分别核对。主要维护人、替补检查人：待团队指定。

## 当前实现入口

风险人员（#254）使用 [riskPeople 应用用例](../../../api/application/project/riskPeople.ts) 编排读取、管理权限、版本检查、人员与审计写入；[riskPeople 纯规则](../../../domain/project/riskPeople.ts) 接收普通人员 ID 和资格事实，保留原有历史角色；[人员仓储](../../../db/repositories/project-risk/riskPeople.ts) 以最小操作接口封装真实同步事务，复用共享权限 reader 与 writeMemoryChange。旧 create/update 的 owner 适配以及 AI 审核仓储复用同一规则，不暴露原始事务给人员应用层。当前行为、回退、专属测试及与 #253/#256/#257 的待验范围见 [#254 记录](../../team/feature-254-risk-people.md)，不代表整个风险模块已完成迁移或联合验收。

风险基础编辑 #253：原 projectRisk create/update 委托 [riskOperations](../../../api/application/project/riskOperations.ts)，[riskAccess](../../../api/application/project/riskAccess.ts)接收模块 reader 并复用 domain 权限。SQL 和同步事务由 [riskEditingRepository](../../../db/repositories/project-risk/riskEditingRepository.ts) 与 [riskAccessRepository](../../../db/repositories/project-risk/riskAccessRepository.ts) 持有，原始 Drizzle 事务不再流入这两个应用文件。[riskEditing 纯计算](../../../domain/project/riskEditing.ts)负责默认负责人/编号；[技术回执键](../../../api/core/project/riskOperationKey.ts)保留原指纹协议。输入/错误/版本/审计/Outbox 保持原链路兼容；相邻状态与 AI 操作不在本单迁移范围。权限 reader 由人员/图片仓储在自身事务中复用，顺序集成和联合验证见 [#253 记录](../../tasks/253-risk-editing.md)。

首次盘点基于 `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`；项目读取样板见 [PR #114](https://github.com/ARMYAMY/fde_v2/pull/114)，项目基础信息更新样板见 [Issue #118](https://github.com/ARMYAMY/fde_v2/issues/118)。A 的密码登录与项目读取已进入 `dev-architecture`，工程基础见 [PR #113](https://github.com/ARMYAMY/fde_v2/pull/113)。各项远程 CI、评审、审批例外及合入证据统一查关联 PR／Issue，不在模块卡缓存临时状态。源码已实现不等于完成业务验收，也不授予 main 发布或服务器操作权限。

| 职责 | 实际路径 | 边界与验证证据 |
| --- | --- | --- |
| 页面 | [ProjectList](../../../src/pages/ProjectList.tsx)、[ProjectOverview](../../../src/pages/ProjectOverview.tsx) | 保留原页面、UI 和各 Tab；密码登录边界另见[身份模块卡](identity.md) |
| 接口 | [project router](../../../api/routers/project.ts)、[路由注册](../../../api/router.ts) | 读取与 update 委托应用用例；router 继续负责 schema、protectedQuery、特性开关及原错误协议，其余写接口保持原入口 |
| 纯权限规则 | [domain/project/access.ts](../../../domain/project/access.ts) | 已提取为单一权威实现，角色与访问语义保持；旧 [projectPolicy](../../../api/services/projectPolicy.ts) 只兼容重导出 |
| 读取用例 | [api/application/project/readProject.ts](../../../api/application/project/readProject.ts) | 承接列表、可选成员、详情、概览四个读取用例，正式运行验证记录见 PR #114 |
| 数据读取 | [projectRepository](../../../api/repositories/projectRepository.ts)、[accessScope](../../../api/repositories/accessScope.ts) | SQL 范围、分页及关联保持；首轮不改表结构 |
| 更新用例 | [updateProject](../../../api/application/project/updateProject.ts)、[writeAccess](../../../api/application/project/writeAccess.ts) | 基础信息更新编排权限、字段、同步事务、审计、历史及 Outbox；共享可编辑项目检查、NOT_FOUND 与 CONFLICT 行为 |
| 更新数据访问 | [projectWriteRepository](../../../api/repositories/projectWriteRepository.ts) | 共享 SQL、同步事务入口、审计与历史写入，供新用例与旧 service 复用；版本匹配后更新项目及记忆元数据 |
| AI 分析请求编排 | [requestAnalysis](../../../api/application/project-ai/requestAnalysis.ts) | #120 本批仅提取资料选择、输入指纹、批次复用和入队；路由保留原鉴权、开关与模型检查顺序 |
| AI 分析请求数据访问 | [projectAiAnalysisRepository](../../../api/repositories/projectAiAnalysisRepository.ts) | 原资料范围/版本查询和 run 持久化的单一实现；不改变表、唯一键或分步失败行为 |
| 项目整理请求编排 | [requestOrganize](../../../api/application/project-ai/requestOrganize.ts) | 项目页面主入口的资料检查、指纹、批次复用、缺任务恢复与入队；原 route 保留鉴权、开关、模型配置及修订检查 |
| 项目整理请求数据访问 | [organizeRepository](../../../db/repositories/project-ai/organizeRepository.ts) | 本批达到 v3 的 db/repositories 目标；资料查询、run 创建/查找、任务存在性与失败重置保留原 SQL |
| 候选生成用例 | [extractCandidates](../../../api/application/project-ai/extractCandidates.ts) | 组织最新可用解析、项目快照、原模型提示词/参数、证据过滤和保存；旧 handleCandidateExtractJob 仅适配 |
| 候选生成数据访问 | [candidateRepository](../../../db/repositories/project-ai/candidateRepository.ts) | 原批次/资料/上下文/待确认查询、生成专用去重查询；候选插入与 run 完成仍同一同步事务，失败状态沿原路径写回 |
| 兼容与其他写入 | [projectService](../../../api/services/projectService.ts)、[Outbox](../../../api/services/domainOutbox.ts) | update 兼容重导出到新用例，其余 13 个函数主体保留；创建、成员、阶段及 AI 等不随此次迁移重写 |
| 约定 | [contracts/project.ts](../../../contracts/project.ts) | schema 与业务规则分工，不改权限和公共协议 |

当前读取路径为：原页面 → project router → readProject 应用用例 → 项目 repository／SQL 范围，应用用例调用 domain 的权限规则。列表用例为 listReadableProjects，可选成员为 listProjectMemberOptions；readProjectDetail 先获取受范围限制的项目，未获准时返回 null，不继续查询成员／历史；readProjectOverview 在已获准详情之后查询统计。router 将空结果转换为原有 NOT_FOUND 响应。

更新路径为：project router → updateProject 应用用例 → writeAccess／domain 权限规则 → projectWriteRepository 同步事务。项目字段、version、memoryRevision、摘要状态、审计、访问级别历史及 Outbox 在同一事务中写入；版本不匹配返回原 CONFLICT，Outbox 写入故障使整笔事务回滚。不可见项目、无编辑权限与更改访问级别的管理权限仍按原行为区分。

保留两项历史兼容边界：空变更在权限检查后直接返回，仍不校验传入的旧版本；有变更时返回原响应快照，数据库中的记忆元数据和更新时间另外推进。这是本次保持的旧行为，不是新功能应复制的推荐设计。旧 projectPolicy 不保存第二份规则，旧 projectService 的 update 仅兼容重导出；共享访问与数据辅助函数由新旧路径共同使用，不复制权威实现。创建、成员、阶段和其余 AI 能力保留既有路径，不是全部项目写入或全模块六层迁移完成。

Issue #120 本批的 AI 路径为：原 `requestAiAnalysis` 路由保留 schema、特性开关、用户范围、项目 edit 权限与模型可用性检查，再委托 requestAnalysis 应用用例，经 projectAiAnalysisRepository 访问资料及批次，复用原 backgroundJobs 入队与重试。原生成 Worker 与九类人工确认共享事务引擎不迁移、不复制，公开接口与前端不变；避开 #121 项目前端及 #66 知识包导航。

请求仍按规范化来源 ID、最新可用解析版本和内容计算原输入指纹，复用同项目/指纹/提示版本的 run 与业务键任务。保持原分步持久化：run 已创建但入队失败时，重复请求修复缺失任务；已失败 run 重置后，响应沿用原快照而仅显式覆盖 status。它不是将整个请求改为原子事务。采纳中的正式记录、证据、审计、事件、Outbox 和直接入队的摘要任务仍使用原共享事务。

[Issue #123](https://github.com/ARMYAMY/fde_v2/issues/123) 区分另一条项目页面主入口 `requestProjectOrganize`：它由 [projectMemoryAiProcedures](../../../api/routers/projectMemoryAiProcedures.ts) 保留接口检查，并委托 [requestOrganize](../../../api/application/project-ai/requestOrganize.ts) 编排，按记忆修订号、来源版本和文件摘要计算指纹，经 `project_organize` Worker 复用解析后再抽取候选，不是上述 requestAiAnalysis 应用用例。原实现的入队失败恢复缺陷已由 [PR #124 首轮 CI](https://github.com/ARMYAMY/fde_v2/actions/runs/46367286234) 复现；最小修复只让既存 `parsing` 批次在缺少原业务键任务时补建，唯一键处理重复入队。有任务的 parsing、done/pending/running/waiting_review 仍原样返回；failed 的原重试路径不变。不扩展协议、不迁移生成/确认引擎、不接触 #121/#66 前端。隔离测试覆盖本入口经真实队列、受控模型到人工确认正式需求的链路，以及同进程并发恢复、丢响应、任务/终态兼容和权限/版本边界；修复与合入后的通过证据查 [PR #124](https://github.com/ARMYAMY/fde_v2/pull/124)，不能以测试定义代替验收。

## 本批迁移前后与剩余过渡

[Issue #125](https://github.com/ARMYAMY/fde_v2/issues/125) 的调用链为：原页面 → `requestProjectOrganize` 路由 → requestOrganize 应用用例 → db 仓储及原队列；解析、候选生成和人工确认仍复用原服务。原路由本入口中的编排与 SQL 实质迁出，不保留第二份实现。失败 run 的旧返回快照、分步成功和 #123 恢复语义保持；两个分析入口的指纹不同，不强行合并。已有 26 项后端贯通用例及 Excel 失败重试等原回归保持，正式结果以本批 PR/实际 dev push CI 为准。

| 职责 | 迁移前 | 本批后 | 剩余安排 |
| --- | --- | --- | --- |
| 整理请求编排 | AI 路由内 | api/application/project-ai/requestOrganize.ts | 已提取本用例；生成/确认另批 |
| 整理资料与批次数据访问 | AI 路由内 | db/repositories/project-ai/organizeRepository.ts | 新仓储进入目标数据目录 |
| 其他数据访问与连接 | api/repositories、api/queries | 本批保持 | 按模块另批迁至目标 db；不复制连接或算法 |
| 交互接口 | api/routers、routes | 本批保留兼容 | 以后评估迁入 api/interfaces，不夹带本次 |

## 项目只读 MCP（#383）

[项目应用层](../../../api/application/project/projectMcpTools.ts)统一导出 `projectMcpTools: readonly McpTool[]`。下表首批三项之后依次接入三组查询，合计 12 项。每项都要求 `project:read`、项目空间开关和当前账号的项目读取权限。[公共层](../../mcp-access.md)负责认证、授权、注册和审计。客户端能发现的工具以[正式名单](../../../api/application/mcp/projectTools.ts)为准。只从统一导出筛选一次，不再追加专项数组。[原件下载](../../tasks/402-project-mcp-download.md)单独接入。

- #396 [业务查询](project-mcp-business.md)包含 `list_my_tasks`、`list_project_requirements`、`list_project_risks`。首批和本组共用[查询入口校验](../../../api/application/project/mcp/readTool.ts)，从公共层身份取用户 ID 和角色，按契约校验参数，统一拒绝不可见对象。
- #397 [计划查询](../../tasks/397-project-mcp-plan.md)包含 `list_project_plan`、`get_project_gantt`、`get_project_progress`。保留项目计划开关、日期和进度规则。
- #401 [资料查询](../../tasks/401-project-mcp-library.md)包含 `list_project_files`、`get_project_file`、`read_project_file`。资料可见性、正文权限和分段版本由资料链路核对。

首批[参数契约](../../../contracts/projectMcp.ts)同时生成发现用的 JSON Schema 和运行时严格校验，不能传入操作者或额外字段。任务查询还需要项目计划开关。

| 工具 | 业务参数 | 结果 |
| --- | --- | --- |
| `list_projects` | 可选 `search` 匹配项目名称或编号，`scope` 默认为 `all`，`mine` 限本人负责或尚未退出的项目 | 项目 ID、编号、名称、阶段、状态、受阻标记、负责人和当前成员 |
| `get_project` | `projectId` | 列表字段及背景、目标、范围、完成标准、当前情况和工作台概况统计 |
| `list_project_tasks` | `projectId`，可选单个 `status` | 项目 ID 及任务编号、标题、有效关联需求、负责人、协作人、状态、排期、受阻原因和备注 |

- 首批两个列表按 ID 降序，`limit` 默认 20，范围 1 到 50。空页返回 `items: []`，末页的 `nextCursor` 为 `null`。下一页保持原筛选，将上次的 `nextCursor` 作为 `cursor`。每次请求重新判权。
- [分页仓储](../../../db/repositories/project/projectMcp.ts)在同一读事务中应用 [projectScope](../../../api/repositories/accessScope.ts) 并读取当页关联。仅返回未删除任务，需求和协作关系还须匹配项目和任务。详情走 [readProjectOverview](../../../api/application/project/readProject.ts)。只返回指定业务字段，无权与不存在的项目返回相同错误，异常交给公共 RPC 层处理。
- [入口测试](../../../tests/integration/projectMcpTools.test.ts)分别检查 12 项定义和当前正式名单，核对未注册工具按未知名称拒绝、报价权限隔离及审计。[组合测试](../../../tests/integration/projectMcpBusiness.test.ts)使用[测试装配](../../../tests/support/projectMcpQueries.ts)替换名单，用同一令牌跨组查询受限项目并验证退出后失效。
- 公共维护人正式接入九项时，同步更新入口的发现和拒绝断言，移除业务、计划及资料三套测试对公共名单的替换，保留明确的查询清单断言。用两个授权测试账号在 Codex 核对发现、实际调用与撤权。回退先恢复公共名单，再撤回项目侧汇总，保留专项实现、业务数据与审计。

## 数据、权限和调用方

项目读取至少关联 projects、projectMembers、customerGroups、users、stages；列表还展示 nextAction，概览计数关联需求、计划、资料、风险等板块。数据结构见 [db/schema.ts](../../../db/schema.ts)，连接见 [connection](../../../api/queries/connection.ts)。不能把“项目页面”理解成只依赖一个表。

列表和详情使用 SQL 访问范围；abilities 与写入使用 domain 纯权限规则，两者需按合法数据和角色矩阵联合验证。保持 internal／restricted／confidential、负责人、成员、观察者和管理员的既有含义，不在架构移动中重新定义权限。

调用方包括项目页面、资料权限、计划、AI 审核、交付，以及报价／合同的项目关联。修改共享规则或读取结果时，应查这些调用方。frontend 对 AppRouter 的纯类型导入不是后端运行时代码，但仍需遵守浏览器边界检查。

现有 AppShell 会额外请求客户、待办、管理员计数和特性开关；ProjectOverview 会组合资料、AI、计划和交付组件。样板聚焦登录后列表／基础详情读取，以及一个基础信息更新用例，其他能力保留原实现，不通过删除既有接口来得到小骨架。

## 验证与禁止事项

### 候选生成主体迁移（Issue #128）

当前链路：原 API 请求 → 原队列/Worker 注册 → handleCandidateExtractJob 兼容适配 → extractProjectCandidates 应用用例 → db 仓储 + 原模型能力。旧生成函数主体与 findCandidateDuplicate SQL 已迁出，原入口没有保留第二份编排。提示词、schema、来源顺序、项目快照转换、模型参数、证据过滤、结果计数和保存事务保持。上文 #120/#125 中“生成引擎仍在原服务”描述的是其当批范围；当前生成主体以本节和新用例为准，旧服务仅保留生成适配入口及待迁的其他职责。

[Issue #179](https://github.com/ARMYAMY/fde_v2/issues/179) 将展示、引用匹配、定位及去重材料构造提取至 [candidateRules](../../../domain/project-ai/candidateRules.ts)。[candidateDedupeKey](../../../api/core/project-ai/candidateDedupeKey.ts) 对材料计算 SHA-256。旧服务保留调用方使用的导出，并把同一定位函数和去重函数传给生成用例。仓储在保存候选的同步事务内计算键，单条审核沿旧入口校验已有键。

既有26项 [pipeline](../../../tests/integration/projectAiPipeline.test.ts)、[生成/确认工作流](../../../api/services/projectAiWorkflow.test.ts) 和 [文件故障](../../../tests/integration/documentFailure.test.ts) 保留；本批不通过改测试、提示词或重试语义让迁移变绿。原执行权/迟到输出、来源变化等风险仍另验，不因代码搬迁视为已修复。实施 #128 时，PR #127 正在修改模块地图与前端，#128 通过本卡登记了生成用例的入口。

本批来源、目标、CI 和未覆盖项见 [Issue #128](https://github.com/ARMYAMY/fde_v2/issues/128) 关联 PR。完成作者自检和 CI 后交用户指定 PR Agent 评审，通过前保持未合并；作者自检不代替该评审。源码迁移不等于 main 晋级、服务器部署或真实模型/客户业务验收。

- [projectPolicy.test.ts](../../../api/services/projectPolicy.test.ts)：继续通过旧兼容入口验证 domain 权威实现的访问级别、成员和观察者规则。
- [authHttp.test.ts](../../../tests/integration/authHttp.test.ts)：保留原 HTTP 权限和事务用例，新增项目读取兼容场景；按三个访问级别展开，加上非零跨项目聚合、过滤分页和匿名／非法编号／缺失项目边界，共定义六项读取场景，不代表本轮已执行通过。
- 同一 HTTP 文件的 update 兼容测试共定义 12 个实例，覆盖全部普通字段、负责人／管理员访问级别修改、三类访问级别权限、`canViewConfidential=0` 成员／观察者拒绝、匿名／非法／跨项目边界、重复版本、空变更旧版本、原响应快照与数据库新元数据，以及真实 Outbox 插入故障的整笔回滚。另模拟事务提交后丢失适配器响应，确认客户端报错后按旧版本重试不会重复写入；这不等于 TCP 或浏览器故障恢复验收。
- [projects.spec.ts](../../../tests/e2e/projects.spec.ts)、[project-create.spec.ts](../../../tests/e2e/project-create.spec.ts)：现有项目和创建浏览器路径。
- [concurrencyRecovery](../../../tests/integration/concurrencyRecovery.test.ts)：update 双进程用例让两个独立 PID 同时提交同版本，只允许一胜一冲突；项目、审计、访问历史、事件与 Outbox 必须精确匹配胜者，不能只检查记录条数。恢复另见 [projectRecovery](../../../tests/integration/projectRecovery.test.ts) 的适用范围。
- [projectAiPipeline](../../../tests/integration/projectAiPipeline.test.ts)：从 HTTP 请求经正式队列处理器生成非空 requirement 候选，再由负责人 HTTP 编辑确认；不预置候选，私有真实 SQLite/SQL/事务与受控模型响应验证重复、部分成功修复、有限重试、持久化及确认事务故障、角色和跨项目边界。连接绑定与特性配置是隔离夹具装配。测试先在旧实现验证，再对最小拆分验证，具体提交/结果见 [PR #122](https://github.com/ARMYAMY/fde_v2/pull/122)；不等于真实模型、TCP、前端、双进程生成、租约失效或来源变更的完整验收。

新增读取场景检查响应字段、abilities、成员和历史归属，使用两个项目中不同的非零统计识别串项目或漏聚合，并比较项目业务记录前后状态；登录日志的既有写入单独允许。列表、可选成员、详情和概览均有匿名访问边界。它们是已提交的验证代码，实际结果仍以对应候选的远程 CI 为准。

正式 CI 使用独立合成库，记录来源、目标和被测 SHA；[覆盖率配置](../../../tests/coverage-baseline.json)将原项目权限门槛等值迁至 domain/project/access.ts，并为 api/application/project/updateProject.ts 设定行与分支均 100 的门槛。不能把重导出空壳的覆盖当作实现覆盖；这些数字是配置要求，不是本文提供的实测成绩。domain 全目录及同目录测试纳入服务端／测试类型检查；前端批准基线和依赖锁文件保持不变。实际 CI、评审与合入结果查 Issue #118 关联 PR。真实 OAuth、全部项目写入及 C AI 重构不因此视为完成。

禁止跳过服务端权限、仅隐藏按钮代替授权、删审计／Outbox 来降低依赖，或把当前主库用于“只读”验证。连接本身含 WAL 与结构自愈；调用 API 读取不等于数据库绝对无写入。业务写入、真实附件和模型副作用另按任务范围验证。


## #248 关联证据与拒绝候选

旧服务的 `attachProjectCandidateEvidence` 保留原签名，委托 [reviewActions](../../../api/application/project-ai/reviewActions.ts)。应用层安排目标存在性检查、证据登记、项目变更、候选状态更新和末次摘要；[reviewRepository](../../../db/repositories/project-ai/reviewRepository.ts) 在同一同步事务中复用已有证据、摘要入队和唯一 `writeMemoryChange`。原八种目标检查及已删除需求、计划项过滤保留。

`rejectAiCandidate` 路由保留参数、开关与用户范围检查，应用层按原次序读取候选、调用项目管理权限检查、条件更新 pending/version。拒绝只更新候选，不推进项目修订或新增审计、事件、Outbox、摘要任务。工作流测试追加真实 SQLite 的拒绝/重复/越权和关联失败回滚回归；实际运行以 #248 对应 PR 隔离 CI 为准。

## #188 九类候选的人工确认

[projectMemoryAi](../../../api/services/projectMemoryAi.ts) 保留 `acceptProjectCandidate`、`acceptProjectCandidatesBatch` 和 `commitProjectReviewBatch` 三个兼容入口。[reviewCandidates](../../../api/application/project-ai/reviewCandidates.ts) 编排单条、同类批量和混合批量确认，登记证据、项目变更和候选状态。同类按请求顺序处理，混合批次按类型排序，同类型保持请求顺序。[acceptCandidate](../../../api/application/project-ai/acceptCandidate.ts) 按九类候选处理正式业务对象。

[reviewRepository](../../../db/repositories/project-ai/reviewRepository.ts) 向应用层提供同步事务接口 `ReviewTx`，[reviewEntities](../../../db/repositories/project-ai/reviewEntities.ts) 执行正式对象的数据访问。每次确认复用 `writeMemoryChange` 推进项目修订并写入事件、审计和 Outbox。批量确认共用一笔事务，按最终修订号写入一个摘要任务。

预览与混合提交共用 [reviewDependencies](../../../domain/project-ai/reviewDependencies.ts) 的纯依赖规则。提交时在写事务内重读所属阶段、关联需求等项目事实，再执行写入。只附证据继续调用旧服务的 `attachProjectCandidateEvidence`。拒绝候选由 [AI 路由](../../../api/routers/projectMemoryAiProcedures.ts) 的 `rejectAiCandidate` 处理。

## #133 项目总览保存补齐

以 `bbf78118a6c5993681cf2bac4b3708a459760508` 为开发基线，完成标准增加 `projects.acceptance` 可空文本字段。既有读取仓储查询整行，详情和概览均返回该字段。更新继续走 `contracts/project.ts` → `api/application/project/updateProject.ts` → `api/repositories/projectWriteRepository.ts`，权限、版本条件、事务、审计和 Outbox 沿用原实现。

四项编辑以 Unicode 码点计数（含空格和换行），新提交最多 500 字，然后按既有方式去除首尾空白。旧长文完整保留，更新其他字段不校验未提交的旧文本。创建接口保留原边界。真实项目页面与导出以服务端完成标准为准，本机旧草稿折叠保留供人工复制核对，不自动上传。独立开发浏览器样例保留本机存储。

发布前用一致备份验证并运行 `migrate-project-acceptance`。该工具随 package.json 的构建清单交付，检查真实列并幂等追加，不按记账状态跳过结构校验。回退代码前保留新字段及新增数据，旧版不会展示新字段，不删除列或自动用旧备份覆盖新写入。

回归覆盖 `tests/integration/authHttp.test.ts`、`tests/integration/migrations.test.ts` 和 `tests/e2e/projects.spec.ts`。正式检查按 tests/README.md 在隔离 CI 执行。此处是实现说明，不代表测试已通过或已部署。


## #139 关键事项共享保存

从包含 #138 的 `92d7fc1ec2e741c9cf591a4c379ebaa514161e8c` 开发。接口 `project.listKeyItems/getKeyItem/createKeyItem/updateKeyItem/deleteKeyItem` 通过 [projectKeyItems 契约](../../../contracts/projectKeyItems.ts) 校验，委托 [keyItems 应用用例](../../../api/application/project/keyItems.ts)，SQL 位于 [keyItemsRepository](../../../db/repositories/project/keyItemsRepository.ts)。沿用既有项目查看/编辑权限和同步写事务；不增加权限体系、连接或事务框架。

新增 `project_key_items`，每条独立版本，按服务端创建时间、数值 ID 升序。内容最多 200 Unicode 码点（含空白/换行，先计数再 trim）。创建使用客户端预先持久化的 UUID key，并核验创建人及原始文本；同请求只形成一条记录，后续已编辑/删除也不重新创建。编辑/删除携带 expectedVersion 和 operationId，版本冲突保留输入；事项、项目版本/更新时间/记忆修订、审计与 Outbox 原子写入。删除标记用于可靠核对，不新增用户回收站能力。不同事项使用各自版本，避免整集合覆盖他人内容。

[OverviewKeyItems](../../../src/components/project/fusion/OverviewKeyItems.tsx) 保留卡片和失焦编辑。已知服务端错误直接展示；响应不明时创建按 key、编辑按 operationId/版本、删除按该 key 的删除标记查询实际结果，不能仅按文本猜成功。新增身份在当前账号/项目的本地 pendingKeyItemCreate 中先保存；刷新后显式重试仍使用同一个 key。读取失败不回退成旧本机集合。旧 overview.keyItems 在折叠区供人工核对，不自动上传；开发 mock 保持本机模式。导出概览从同一共享接口读取关键事项。AI 引擎本单不修改或接入。

部署前通过一致备份验证并运行 [migrate-project-key-items](../../../db/migrate-project-key-items.ts)，工具在 package.json 构建清单登记。新库 schema 与旧库追加结构一致；重复执行保留记录及删除标记。旧程序可忽略新表；回退保留新表与数据，禁止用旧备份直接覆盖后续业务写入。此任务不执行部署。

测试定义覆盖真实 HTTP 的双账号读写、码点边界、越权与跨项目、逐条版本及删除交错、三类响应丢失、重复创建和事务回滚；迁移覆盖旧库/新库/重复执行，独立进程重启核对顺序和内容，浏览器覆盖卡片保存、失败草稿、恢复、旧本机内容及桌面/手机。正式结果以 #139 对应提交的隔离 CI 为准，同进程请求交错不冒充双进程压力测试，页面刷新同步不代表实时推送。

## 需求撤回与任务归属（#197）

#213 的任务归属增量入口为 [taskRequirements](../../../api/application/project/taskRequirements.ts) 与 [taskOperations](../../../api/application/project/taskOperations.ts)，界面复用 [TaskRequirementEditor](../../../src/components/project/fusion/TaskRequirementEditor.tsx)。复用既有项目事件保存事务回执，历史异常由管理者核对快照后显式修复，不自动选择归属。兼容、恢复和专属测试见 [#213 说明](../../tasks/213-task-requirements.md)，实际验证状态以对应 PR 为准。

#312 需求页 [TaskCards](../../../src/components/project/fusion/TaskCards.tsx) 仅当项目负责人或管理员查看历史异常任务时挂载既有归属编辑器。普通成员可查看任务，不显示修复入口，也不额外查询归属快照。[异常识别](../../../src/features/project/requirements/useTaskRequirementRepair.ts) 保留无可见归属、多关联、已拒绝的入口。对管理者视口内只有一条可见关联的任务，用 #213 只读快照识别列表过滤掉的其他关联，修复前仍须核对最新快照。当前 FusionPlan 只读，旧 ProjectPlanPanel 保留共享调用。

项目负责人或系统管理员通过需求卡片预览服务端任务集合，确认后在同一写事务中撤回需求和任务。重新校验项目版本、需求版本和任务 ID 及版本。集合变化需重新确认，涉及历史多重归属时提示任务并保留整组数据。任务新增要求一条同项目的有效需求，改挂需要明确原归属。AI 行动项在人工采纳时执行同一约束。

需求修订、任务事件、交付引用和资料原件保留。工作视图、搜索、统计与新的关联选择排除已删除记录。发布前应在一致副本上运行随构建提供的 `migrate-workspace-plan` 扩展迁移，旧库新增可空删除时间和操作者。回退需保留识别删除标记的读写逻辑，直接运行旧版本会重新展示已撤回记录。

## 任务状态与备注保存（#216）

[TaskStatusNotesCell](../../../src/components/project/fusion/TaskStatusNotesCell.tsx) 承接任务卡片的状态及备注行内编辑，分别复用 `changeTaskStatus` 和 `updateItem`。草稿按字段独立保留，编辑开始记录版本；状态与原因共同提交，备注请求只包含备注及版本。字数沿用后端 trim 后 5000 UTF-16 长度限制，超限不截断输入。

明确的权限或版本错误保留草稿，用户核对当前保存值后显式重试；网络结果不明时回读任务字段及预期下一版本，不能确认不报成功。正常保存也回读当前值，再刷新既有计划、需求、概览及时间线查询。后台查询错误不卸载已有缓存页面，避免丢失编辑器。现有状态、进度、事务、事件及 AI 历史规则保持；协作人员近况需与 #215 服务端名单联合验证。

回归入口：[后端状态与备注](../../../tests/integration/taskStatusNotes.test.ts)、[浏览器保存与跨账号视图](../../../tests/e2e/task-status-notes.spec.ts)。实际通过范围与候选提交以 #216 PR 的隔离 CI 为准，不代表部署或联合验收完成。

## #214 手工任务名称同名确认

例外开发基线为当时未合并 PR #244 的 `7deccb093a6ac8e964f0ba10d77c3514fbdb666a`，#214 独立分支／worktree 开发，原草稿 PR 暂以 #213 分支为目标。#244 合入后，PR #247 已改回 dev-architecture；本次先整合 `2d00d33563cde741409f8d83222da359c01c185b`，再整合包含 #250 的目标 `031df700ec606449d0e4dd7e78587d37fc3e0fdc`。共享 CI 保留目标分支由协调人统一合入的浏览器预算与有界报告导出改动。创建事务同时保留同名确认与成员资格校验，并以改名、人员／日期保留、改挂、删除原需求的组合回归验证集成。CI、评审和最终合入状态以 Issue/PR 最新记录为准。

`projectPlan.checkTaskTitle` 经项目编辑授权委托 [taskTitles 用例](../../../api/application/project/taskTitles.ts)，由 [taskTitles 仓储](../../../db/repositories/project-plan/taskTitles.ts) 只读查询同项目任务及同项目需求归属。名称沿用 #196 的精确 trim 比较，大小写、内部空白不折叠；包含 done，排除 cancelled、deletedAt 与阶段项。历史无有效需求时提示未关联，异常跨项目需求信息不返回。需求同名提示仍保持保存后的非阻断提醒，不因本单改变。

手工创建、需求确认建任务及任务重命名在原写事务内复查同名。确认摘要绑定项目、名称、排除自身和当前匹配任务及归属集合；集合变化须重新核对。默认“新任务”只在创建时豁免，重命名不豁免；旧表单原样提交名称不阻断其他字段。沿用原权限、版本、事务、事件／审计／Outbox 和 #213 回执重放；未新增存储结构或同名唯一约束。AI 的候选同名规则不在本单改动范围。

Fusion 任务卡片及已有计划表单使用就地确认区展示任务编号、名称、需求。取消只保留草稿，提交失败不清空草稿；不自动覆盖版本冲突。浏览器示例使用相同精确比较和本地确认流程，正式项目不以示例缓存覆盖服务端结果。

冻结的五个初始化／打包共享文件、db/schema.ts、package.json、锁文件与 CI 配置均无本单修改。专属验证定义在 `tests/integration/taskTitles.test.ts` 与 `tests/e2e/task-titles.spec.ts`，包含事务回滚、确认后出现新匹配、重放、权限／跨项目隔离、默认连续新增、取消／保稿、1440／1024／390／375 布局和双账号操作。实际通过结果查关联 CI；#215／#217 的最终联合验收另行记录。

## 单条任务删除（#218）

`projectPlan.previewDeleteTask/deleteTask` 委托 `api/application/project/deleteTask.ts`，权限沿用 #197 的项目负责人/管理员 manage 权限。确认固定任务版本、项目版本和 #213 归属指纹；事务内重查账号与权限，历史异常先核对，不自动选择所属需求。`beginTaskOperation` 为确切请求保存回执，权限撤回后不能重放；同 operationId 换任务/换参数拒绝。丢响应只能重试原请求或重新核对，不自动覆盖其他人的修改。

#197 和 #218 共用 `db/repositories/project-plan/taskDeletion.ts` 的逻辑删除标记。任务、当前归属及人员关系不物理删除，关系随任务的 deletedAt 退出有效集合，保留审计/AI/交付引用；不把 cancelled 状态当作删除。单条删除连同项目修订、任务事件、审计和 Outbox 同事务提交，列表/任务数/阶段与成员视图读取有效任务。当前需求与其他任务保留，最后一项回到零任务空态。

TaskCards 只挂载独立 DeleteTaskButton。确认对话框失败保留，成功后刷新共享查询；正式页面不再让历史 hiddenTasks 缓存覆盖服务端，隔离样例仍保留本机存储模式。AI 已采用记录仍可读，按同项目任务的删除标记展示“关联任务已删除”，不改确认历史、不跳转到删除目标。

最初临时依赖基线为 #244@7deccb093a6ac8e964f0ba10d77c3514fbdb666a。#244 和 #242 合并后已同步 dev-architecture@2d00d33563cde741409f8d83222da359c01c185b；协作关系随同任务失效并保留历史。联合测试覆盖“设置人员/日期→改挂→删除→再删需求”，实际通过状态以最终候选 CI 为准。专属测试为 taskDeletion.test.ts 和 task-deletion.spec.ts；实际通过状态以 PR 的当前 SHA 和 CI 记录为准。无新表、迁移或依赖；回退保留删除标记和过滤能力，不通过清库或运行不识别标记的旧版本恢复数据。

## 任务排期规则（Issue #217）

[planDates 纯规则](../../../domain/project/planDates.ts) 是前后端共同入口；[后端适配](../../../api/application/project/planDates.ts) 将错误转换为 BAD_REQUEST，供 projectPlan.createPhase/createTasks/updateItem、requirement.confirmAndCreateTask 和 AI acceptCandidate 使用。日期是 YYYY-MM-DD 业务日，不转换为本地时间戳；同时为空、同日和升序有效，单端、倒置、非真实公历日期拒绝。PATCH 未传的一端保留数据库值，显式 null 表示清空；updateItem 在原事务内核对当前版本并合并校验，任何失败整笔回滚。

TaskCards 的临时输入仅存于草稿，取消不写入，非法组合保留草稿方便修正。编辑开始时固定版本；成功、冲突或响应丢失沿用 PlanModel.run 的统一回读，再关闭已提交草稿，提示核对最新日期。任务列表、需求甘特图、项目日历及时间线使用同一份已保存排期。历史异常在列表／旧计划面板提示，在日历范围计算中排除；读取及无关字段修改不自动修正日期。updateItem 在核对版本后比较已提供的日期与库存值：任务／阶段全字段表单回传完全相同的旧日期时，允许保存备注等字段；任何一端实际变化时，合并后的排期须形成合法组合或双空。此兼容例外不放宽新增或 AI 确认的日期规则。

专属验证见 [规则用例](../../../tests/unit/planDates.test.ts)、[事务用例](../../../tests/integration/taskDates.test.ts)、[浏览器用例](../../../tests/e2e/task-dates.spec.ts)，AI 确认回滚补入既有 projectAiWorkflow.test.ts。覆盖闰年、部分更新、批量与确认回滚、旧值保留、历史兼容、双账号跨时区、多视图、冲突和网络故障；桌面及手机宽度均执行。正式结果以 #217 关联 PR 的隔离 CI 为准，未运行不得记为通过。

并行边界：#213 负责归属／创建事务，#215 负责人员，#217 仅在共享写入口挂接日期校验，不整段替换保存逻辑；整合时须保留各项校验在同一事务内。基线为 acc59a3ca559ccacb4c792a0921dea181509bf2e。无表结构、初始化、依赖或部署变更；回退采用任务反向提交，保留已经保存的合法日期。合入前仍需非作者评审及联合验收，未部署。

## 风险图片（#256）

### 历史上传提示（#363）

进入风险卡片后，按账号、项目、风险读取本机最近 20 条上传回执。先由最新列表确认已保存和已删除的图片，再对剩余记录按原 UUID 只读查询。只有同一编号的已保存或已删除结果才能清理对应回执。未找到、未完成、查询失败或编号不符时保留重试路径。自动核对不能发起上传、恢复、清理或删除。显式重试优先于在途的旧查询，同名新选择仍使用新编号。

多条本机提示默认只显示最新一条。关闭仅在当前浏览器的该条回执标记 `dismissed`，旧版没有该字段的记录仍可见。隐藏后重新进入仍会核对，服务端待处理项独立展示。服务端失败项与当前账号、项目和风险下隐藏的回执编号相同时，可重选原文件沿用该编号重试。正在上传的条目不可关闭，其他提示可离线关闭；存储读写失败时保留提示，不能用空列表覆盖原回执。回退前端不会更改服务端图片，旧版本可能重新显示隐藏的提示。见[回执测试](../../../tests/unit/riskImageUploads.test.ts)及[风险图片浏览器测试](../../../tests/e2e/risk-images.spec.ts)。

每次上传或核对结束，在解锁前取消该账号、项目和风险的旧列表读取，按本批尝试过的编号撤下缓存中的旧失败项，再异步刷新。即使上传回包丢失且紧随的查询也失败，旧的放弃按钮都不可用。结果未确认时保留本机回执与重试能力，用户仍能离线关闭提示。只有新列表确认该编号仍为 `failed` 时才重新显示放弃操作。批量汇总只统计本批仍可重试的本机提示。

[图片路由](../../../api/routes/projectRiskImages.ts)分开两种确认意图。`POST operations/:key/abandon` 仅放弃失败记录，`DELETE images/:key` 仅删除生效图片。[应用层](../../../api/application/project/riskImages.ts)复用同一 IMMEDIATE 事务核对编辑权限、项目、风险、编号和预期状态。状态冲突返回 409，不触发审计写入、版本更新或文件清理。已停用的编号可幂等重试，清理沿用原文件意向。上线时前后端须配套并刷新旧页面，旧客户端的放弃和删除使用同一 DELETE 请求，服务端无法识别其原意。

### 上传与存储

交互实现现位于 [project/risk功能组件](../../../src/features/project/risk/RiskImages.tsx)，原fusion路径仅兼容转发。[上传协调](../../../src/features/project/risk/riskImageUploads.ts) 区分新文件选择与显式重试：新选择使用新UUID，原操作重试带文件时必须经服务端校验，丢响应仅在授权回执内容摘要一致时认定成功。成功/删除后清理持久回执；样例项目不挂载服务器请求，原本地图片保留只读。回归同时检查真实POST与同名文件的不同字节，不能只断言缩略图存在。

应用层只使用 `RiskImageStore` 的访问读取、关联写入、文件意向及审计操作，不接触Drizzle事务；仓储创建共用 `RiskAccessReader` 并保持IMMEDIATE事务内授权和写入。共享权限策略由#253维护，文件路径/解码/哈希仍为core技术能力，限额为共享契约。未新增空domain包装或存储表；风险创建和人员的迁层由#253/#254负责。三项联合权限与字段保留需在实际整合候选验收，本单绿色不能替代联合验证。

风险图片使用 [RiskImages](../../../src/components/project/fusion/RiskImages.tsx)、[独立HTTP路由](../../../api/routes/projectRiskImages.ts)、[应用编排](../../../api/application/project/riskImages.ts) 与 [仓储](../../../db/repositories/project/riskImagesRepository.ts)。权限调用 #253 共用的 [riskAccess](../../../api/application/project/riskAccess.ts)，文件路径/哈希沿用附件底座，图片实际解码位于 [riskImageValidation](../../../api/core/riskImageValidation.ts)。独立 [schema](../../../db/project-risk-images-schema.ts) 记录关联、上传回执及每次文件写入意向；初始化/打包由 #254 协调登记。

跨账号读取、损坏/限额、丢响应与清理恢复见 [HTTP测试](../../../tests/integration/projectRiskImages.test.ts)；界面与第二账号见 [浏览器测试](../../../tests/e2e/risk-images.spec.ts)。未执行或未通过的测试不能作为验收；完整基线及恢复边界见 [任务记录](../../tasks/256-risk-images.md)。旧浏览器图片保留，#257 完整风险删除另行接入停用关联/物理回收契约。

## #257 风险删除

删除采用独立应用用例与仓储操作接口，原始事务/SQL留db/repositories；字段deletedAt/deletedBy不改变业务status，closed仍可见。#255统一统计读取riskQueries过滤未删除父对象；人员历史保留但退出有效集合，图片沿用#256停用/持久清理意图与租约机制。编辑/人员/图片/AI旧入口拒绝，历史引用标记删除。详见[契约、分工、测试及升级说明](../../tasks/257-risk-deletion.md)，CI和联合验收以PR实际候选记录为准。

## 风险状态、应对与统计（#255）

`projectRisk.changeStatus/list` 兼容入口分别委托 [状态/读取用例](../../../api/application/project/riskStatus.ts)；[状态契约](../../../contracts/riskStatus.ts) 保留枚举与 note 上限。应用通过 riskEditingStore 使用原版本 CAS/回执/writeMemoryChange，SQL 和原始事务留在 [编辑仓储](../../../db/repositories/project-risk/riskEditingRepository.ts)。[纯规则](../../../domain/project/riskStatus.ts) 校验关闭所需有效措施，并统一 open+mitigating 的未关闭统计（兼容旧记录：未知非 closed 状态仍计入，禁止新写入未知枚举）；[riskQueries](../../../db/repositories/project-risk/riskQueries.ts) 统一列表和概览有效集合，删除过滤由 #257 顺序接入。

[行内编辑组件](../../../src/features/project/risk/RiskStatusMitigation.tsx) 固定编辑起始版本，独立措施仅提交 mitigation；状态与措施同次保存走原状态接口。失败/超限保留完整草稿，未知结果核对原回执，出现后续写入时不覆盖。Risks、导航及概览消费同一规则。范围、依赖、验证与回退见 [任务记录](../../tasks/255-risk-status.md)，实际 CI 以最新候选为准；未迁整模块。

## 资料库单文件上传（#274）

上传表单沿用资料库入口，通过 [上传契约](../../../contracts/libraryUpload.ts) 将一个原件提交至现有 project-files 路由。[应用层](../../../api/application/project/libraryUpload.ts) 核对权限和参数，[格式校验](../../../api/core/project/libraryFormat.ts) 辨识内容，[原件存储](../../../api/core/project/storeLibraryOriginal.ts) 独占写入和同步文件，[资料仓储](../../../db/repositories/project/libraryUpload.ts) 在同一事务复核权限、去重、配额并登记审计。服务端每个文件最多 50 MiB，所有项目资料合计 100 GiB，写入后需保留 1 GiB 可用磁盘。跨请求的操作查询及多文件队列由 #275 接续。

#365 沿用上述入口和存储事务。格式校验严格解码 UTF-8 或带 BOM 的 UTF-16，HTML 额外识别脚本块内的 ZIP 标记字符串，不执行脚本、不解压、不修改原字节。ZIP 文件头和 ZIP64 定位标记保留原始形式。另接受两种固定的混合写法，文件头为 `50 4B 03 5C 78 30 34`，定位标记为 `50 4B 06 5C 78 30 37`。标记必须在完整脚本块内独立成串且引号匹配。TXT 和 Markdown 不放宽控制字符规则。见[格式边界测试](../../../tests/unit/libraryFormat.test.ts)与[混合批次及跨账号下载](../../../tests/e2e/library-html-upload.spec.ts)。

每次尝试生成独立 storageKey。登记失败或重复内容会清理本次写入；清理失败时按日志 library_upload_cleanup_required 的项目、操作标识和 storageKey 排查。进程意外退出时，可在暂停写入后按项目目录与 source_documents.storage_key 核对未登记的文件。历史 SQL 和原文件保留。[存储与边界用例](../../../tests/integration/libraryOriginal.test.ts) 和 [跨成员原件验收](../../../tests/e2e/library-original.spec.ts) 由隔离 CI 运行。

## 资料库代码仓库（#270）

正式资料库通过 `libraryRepositories.list/save/verify` 读取项目仓库、保存登记与按操作者核对回执。普通链接取得稳定的 `link:<uuid>`，绑定使用 `github:<bindingId>`，地址及分支由有效绑定提供。人员引用用户 ID，事务内复查项目访问和新增人员资格。数据层持有 SQLite 事务，登记、版本、回执、项目事件与审计一起提交。第十六步专属 SQL 保留原十五步升级来源。回收、恢复和清除由 #277/#278 接入。整理器与导出仍有历史本机读取路径，须在相应任务中按稳定标识衔接。

## 多文件上传与回执（#275）

独立批次界面按项调用 #274 上传链路，application 协调操作占用/查询，db 仓储在既有事件唯一键上持久化身份并与资料登记事务一起完成成功回执。失败重试复用原UUID，查询重新授权；未知结果不盲目另建资料。名称规则来自 #268，原件/补偿沿用 #274，下载由 #276负责。批次限制、恢复边界和待验收项见[任务记录](../../tasks/275-library-batch.md)。

## 资料库原文件授权下载（#276）

既有 `GET /api/project-files/:sourceDocumentId/download` 保持兼容。路由解析编号与登录态并构造附件响应；[下载应用用例](../../../api/application/project/libraryDownload.ts) 复用项目及原件权限，读取前后核对当前账号、成员及资料归档状态；[资料仓储](../../../db/repositories/project/libraryDownload.ts) 持有原件元数据查询；[文件读取](../../../api/core/project/readLibraryOriginal.ts) 从 #274 登记的唯一 storageKey 读取原字节，拒绝越界路径、链接及非普通文件，并核对登记大小、SHA-256 和读取期间变化。路由不再直接访问 schema/ORM，对应两条架构例外同时移除。此查询不写资料、版本、事件或审计，不改变上传事务。

[下载按钮](../../../src/features/project/library/DownloadOriginalButton.tsx) 每次重新请求服务端，不使用预览缓存或 contentText；网络、权限、资料和文件错误保持为可重试反馈，不将错误响应保存成附件。名称保持 originalFileName 及原始扩展名，title 只用于展示；中文名称通过 filename* 返回，缺原名的历史记录继续使用 download。没有服务端原件的本地资料明确禁用原件下载。所有格式均按 attachment/nosniff/private no-store 响应，HTML 增加 sandbox；ZIP 不解压。无摘要的历史记录兼容读取，但不能宣称已核对上传时摘要。已归档资料沿旧接口拒绝，后续回收/清除由对应任务接续。

[HTTP/文件回归](../../../tests/integration/libraryDownload.test.ts)、[组件回归](../../../tests/libraryDownload.test.tsx) 和 [浏览器验收](../../../tests/e2e/library-download.spec.ts) 覆盖 16 格式上传后第二账号下载校验值、MD/TXT 原编码和空白、撤权/归档/替换发生于读取中、异常原件、中文名、失败重试和刷新。仅定义回归不代表运行通过，实际结果以本任务固定候选的隔离 CI 为准。#275 上传/重试、#268 名称/阶段/列表各自维护，预览与回收链路未迁；回退只撤销本单代码，保留所有原件与元数据。

## 资料名称、阶段与统计（#268）

[独立编辑组件](../../../src/features/project/library/LibraryMetadataEditor.tsx) 固定打开时的资料版本，保存失败保留草稿，丢响应回读当前值，显式核对后才使用新版本重试；现有 Library 页面只挂载与展示。`projectMemory.listSources/updateSourceMetadata` 保留入口、特性开关及可信操作者，将主体交给 [应用用例](../../../api/application/project/libraryMetadata.ts)；[仓储](../../../db/repositories/project/libraryMetadata.ts) 持有同步 IMMEDIATE 事务、范围查询、版本 CAS 和 writeMemoryChange。权限复用 projectScope/canEditProject，不增加第二套授权。

[纯规则](../../../domain/project/libraryMetadata.ts) 统一名称规范、大小写不敏感的有效项目集合查重及阶段数量；[输入契约](../../../contracts/libraryMetadata.ts) 允许仅修改名称或阶段，兼容原 summary/occurredAt 调用。未归档集合一次查询，名称搜索与阶段筛选消费同一列表，分类总数不随搜索减少。旧 null/未知阶段只读映射“其他”，本机旧覆盖不参与共享列表，原本机资料保持且另列。原始文件名/存储/上传人不改；下载名称由 #276 沿 originalFileName，上传通过 #275 消费本单共享规则。

无 schema/迁移改动；未迁的创建文本/链接、归档和 AI 处理入口仍在原模块，回收与永久删除交后续任务。本单不代表资料库整模块迁移。完整基线、分工、实际验证与待验范围见 [任务记录](../../tasks/268-library-metadata.md)。

## 资料库回收站（#277）

[界面](../../../src/components/project/fusion/Library.tsx)在确认对象时固定记录版本，[提交与重试](../../../src/features/project/library/useLibraryRecycle.ts)沿用同一个 operationId。项目成员从 [libraryRecycle.list/change](../../../api/routers/projectLibraryRecycle.ts) 查询及操作，应用重用项目权限。文件和普通仓库要求项目编辑权限，GitHub 绑定同时要求集成开启和项目管理权限。

[事务仓储](../../../db/repositories/project/libraryRecycle.ts)按项目和对象查询最近一次生命周期事件。文件回收改 archivedAt，仓库回收保留原记录和绑定。记录版本、项目版本、事件回执、操作人和审计一并提交。恢复沿用 #268 的文件名称规则和 #270 的仓库名称／地址规则。原件在写事务外核对字节，在事务内复核资格、版本和原件身份。

[普通文件有效性](../../../domain/project/libraryAvailability.ts)约束日常访问。回收前已有的证据关系、抽取文本和旧归档保留原有权限。资料搜索、新 AI 选材、仓库同步和普通项目导出使用有效集合。同步开始时取得的绑定版本和同步状态版本只对应当次操作，晚到的网络结果无法回写到已回收或已恢复的绑定。后续 #278 可按同一个项目、kind、id 和最近的回收事件识别清理对象。依赖和验收见[任务记录](../../tasks/277-library-recycle.md)。

## 资料库预览（#269）

资料名和预览按钮打开同一个[预览弹窗](../../../src/features/project/library/LibraryPreview.tsx)。每次打开和重试都按项目重新查询普通资料列表，取得原件时使用 [#276 授权读取](../../../api/application/project/libraryDownload.ts)。关闭或切换资料会取消读取、释放媒体 URL 和 PDF 渲染资源。独立下载按钮再次请求原件并重新鉴权。

[格式规则](../../../src/features/project/library/previewFormat.ts)使用服务端原始文件名与 MIME。PDF 逐页绘制，图片和 MP3 使用浏览器控件，文本按 BOM 解码为纯文本，长文本可下载阅读；Office、HTML 和 ZIP 显示格式提示。旧资料只展示服务器实际留存的正文、摘要或来源。本地遗留条目提示缺少服务端原件。#277 负责回收状态与普通读取门禁，联验时使用同一地址重新请求，覆盖回收后拒绝、恢复后按当前权限读取。

## 服务端项目资料包（#305）

[导出接口](../../../api/interfaces/project/exportZip.ts)向[应用层](../../../api/application/project/exportZip.ts)传入会话和选择。应用层校验清单，组合 Markdown 和授权附件，调用[安全路径规则](../../../domain/project/exportZipPaths.ts)、[打包与交付](../../../api/core/project/projectZip.ts)和[导出审计](../../../db/repositories/project/exportZipAudit.ts)。文件写入前解除临时路径，取消时关闭文件并归还并发槽。见[任务记录和专项测试](../../tasks/305-project-zip.md)。

## 资料库回收站彻底删除（#278）

在[回收站](../../../src/features/project/library/LibraryRecycleBin.tsx)中，项目管理者可针对一条真实回收记录查看删除影响并二次确认。[libraryRecycle 路由](../../../api/routers/projectLibraryRecycle.ts)使用[共享契约](../../../contracts/projectLibraryPurge.ts)解析请求，[应用用例](../../../api/application/project/libraryPurge.ts)复核当前权限、版本、最近一次回收事件和引用。[引用仓储](../../../db/repositories/project/libraryPurgeReferences.ts)识别须完整保留的历史、跨项目共享原件和本地仓库绑定；[整理任务仓储](../../../db/repositories/project-ai/organizeRepository.ts)在写入选材范围前复核资料有效性。

[事务仓储](../../../db/repositories/project/libraryPurge.ts)把业务删除及审计回执一起提交，再交[文件清理](../../../api/core/project/cleanLibraryOriginal.ts)处理确认的单个原件。失败时保留待清理回执及容量占用，可按原操作重试。删除链接或绑定不访问远端 Git。[任务记录](../../tasks/278-library-purge.md)给出引用规则、共享文件边界、旧数据处理和回退限制。

### 项目导出清单（#303）

[导出弹窗](../../../src/components/project/fusion/ProjectExport.tsx) 通过 [清单路由](../../../api/routers/projectExport.ts) 请求六模块数量。正式项目只使用服务端数据，浏览器样例单独进入 useSampleInventory。依据[选择契约](../../../contracts/projectExport.ts)和[清单规则](../../../domain/project/exportInventory.ts)投影 Markdown 章节或 ZIP 目录。历史可单选，图片只随 ZIP 对应模块导出。

[应用入口](../../../api/application/project/exportInventory.ts) 在[同一读事务](../../../db/repositories/project/exportInventory.ts)中校验当前账号、可读项目和编辑权限。管理员或有项目读取权的非观察员有效成员可以导出。原件另按管理员或有效成员校验。沿用需求的七阶段分类、当前发布架构版本、未删除的业务行、有效图片、未归档资料和 #270 仓库范围。只有登记了存储标识的可读原件计入字节，文件内容完整性由实际读取方核验。读取失败阻止下载，保留选择供重试。

#304、#305 使用 requireExportInventory(actor,input) 的内部结果及[展示信息](../../../db/repositories/project/exportDisplay.ts)，文件读取后重新验证，变化时丢弃结果并刷新。快照绑定账号和全部展示范围，未选模块变化也可能要求重新确认。#306 仅在选择历史时纳入审核版本、批次和来源。待两个格式的服务端下载接入后移除 [下载调度](../../../src/features/project/export/download.ts) 的过渡调用。

复用合成约定见 [HTTP 用例](../../../tests/integration/exportInventory.test.ts) 和[浏览器用例](../../../tests/e2e/export-inventory.spec.ts)。项目 A 设 owner、member、outsider，项目 B 无关。合成原件与纯文本分开计数，覆盖回收恢复、同数量变更、无效选择、权限撤销、双浏览器及失败重试。静态检查不替代隔离 CI。

## 手动需求与直接新增任务（#321）

[需求路由](../../../api/routers/requirement.ts) 保留参数、登录及功能开关检查。[需求用例](../../../api/application/project/requirements.ts) 编排列表、查重、手动创建与修改。[仓储](../../../db/repositories/project/requirements.ts) 在同步写事务中读取最新账号、项目和成员关系，复用项目编辑权限、版本校验与 writeMemoryChange。手动创建一次写入 confirmed，创建与确认使用同一真实操作者和时间，确认说明留空，创建事件记录 manual 来源与状态，无额外审批事件。

列表与写入均按同项目、同对象、同创建人的 human 来源 requirement.created 事件及 v0 唯一键识别手动记录。服务端重新读取来源，[修改规则](../../../domain/project/manualRequirements.ts) 仅允许对手动正式需求的名称、阶段免填原因。修订仍记录操作者、时间和前后值，无原因用空串。其他正式字段、AI 接纳记录及来源不明的正式记录保留原管理权限及原因要求。保留原草稿确认和 AI 审核链路，不迁移历史数据。

[新增任务交互](../../../src/features/project/requirements/useTaskCreation.ts) 复用 projectPlan.createTasks 和 #213 的单一归属、版本及操作回执。首次和后续均直接关联当前手动需求，按回执 ID 选中新任务名称。结果不明时重放同一操作。验证入口为 [HTTP 权限与回滚](../../../tests/integration/authHttp.test.ts)、[AI 接纳](../../../api/services/projectAiWorkflow.test.ts) 和 [任务归属浏览器回归](../../../tests/e2e/task-requirements.spec.ts)。回退代码时保留已确认需求、任务、事件、修订和审计记录。

[任务卡片](../../../src/components/project/fusion/TaskCards.tsx) 自动或手动开始改名时固定初始名称、任务版本及项目版本。后台回读不更新编辑基线。名称去除首尾空白后未变则直接退出，不查重、不写入。实际改名按打开时的版本提交，冲突时显示当前名称并保留草稿。用户核对后可按当前版本继续编辑，再次提交时重新查重。[双账号回归](../../../tests/e2e/task-titles.spec.ts) 覆盖断线重连回读后两种入口的失焦行为和冲突恢复。

[需求卡片](../../../src/components/project/fusion/RequirementCard.tsx) 通过 [useRequirementRename](../../../src/features/project/requirements/useRequirementRename.ts) 在打开编辑器时记录原名称、需求版本和项目版本。重连刷新不改变这三项。名称去除首尾空白后未变，只对当前显示的名称查重。改名按原版本提交，冲突后保留草稿并显示当前名称。点击「核对后继续编辑」只更新编辑基准，后续保存仍校验两个版本。[双账号回归](../../../tests/e2e/requirement-titles.spec.ts) 覆盖失焦零写入、同名提示、冲突保稿和核对后重试。

### #380 知识包联合采纳

调用方先按登录账号和请求号回查已授权回执，再在同一 SQLite 写事务中核定来源、决定和真实客户。将明确采纳的字段及子项传入 [applyProjectKnowledgeIn](../../../api/application/project/projectKnowledge.ts)，返回真实 ID 和事务内版本。外层持久化决定、目标、回执和余项，任何异常必须传播到事务边界。项目侧同批次再次直接调用会报冲突，原回执由 #374 返回。只有暂缓或拒绝时跳过本接口。

新增项目复用 [insertProject](../../../db/repositories/project/insertProject.ts)。概览实际差异只记录一次，需求先确认，任务关联只允许同项目未删除且已确认或进行中的一项。任务创建复用 [insertTasksIn](../../../api/application/project/taskRequirements.ts)，风险复用原有人员、状态与版本约束。调用方按返回编号刷新 project.get、project.getOverview、requirement.list、projectPlan.list、projectRisk.list 和时间线。[隔离回归](../../../tests/integration/projectKnowledge.test.ts)覆盖联合回滚、第二账号及旧版本。

#### 明确勾选的原件

#374 验权、查回执并固定选择和来源。仅新项目且选中原件时，先按服务端请求摘要调用 [reserveProjectId](../../../db/repositories/knowledge-pack/projectMaterials.ts)。已有项目使用实际 ID、客户和旧版本。证据材料不自动入档。

- 逐份选择使用 `kind: "source_document"`、`operation: "attach"`、`value: {}` 和唯一一条 `sourceRefs`。只从 #381 已授权的勾选结果生成。将同一组选择、绑定当前账号和草稿的材料仓储、项目目标、编号、请求键及同步复核函数传给 [withProjectOriginals](../../../api/application/project/knowledgeOriginals.ts)。文件读写、格式及摘要检查在事务外完成。
- 同步回调中开启唯一的 immediate 写事务，重新核对来源、权限和客户。将回调参数作为 `applyProjectKnowledgeIn(tx, actor, input, prepared)` 的第四个参数，登记、关联、决定和回执全部成功后才提交。普通建项不传预留，无原件时沿用三个参数。
- [登记与复用](../../../db/repositories/project/knowledgeOriginals.ts)共享资料库写入规则，复用已登记的有效文件时仍检查项目版本和字节。回滚只清理本次新建且未登记的文件，清理失败保留定位日志。已绑定资料可回收和恢复，禁止彻删。验证见[隔离回归](../../../tests/integration/projectKnowledgeOriginals.test.ts)。

回退时关闭知识包项目采纳入口，保留原项目、修订、审计、回执和草稿。不得串调独立事务或向公共路由暴露内部项目适配。
