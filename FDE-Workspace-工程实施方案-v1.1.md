# FDE Workspace 工程实施方案 v1.1

> 日期：2026-10-09  
> 状态：工程实施设计稿（第二轮评审修订），尚未修改业务代码  
> 基线：现有 FDE 工作台，React + tRPC + Hono + Drizzle + SQLite  
> 与 v1.0 的关系：v1.0 保留为长期产品蓝图；v1.1 收缩首期范围并补齐迁移、权威数据源、权限、索引一致性和回滚设计。

本次评审修订增加：多项目证据关联、旧接口兼容、任务执行令牌、项目记忆修订号、AI与中文检索评测、功能开关运行语义和备份恢复演练。

## 1. 本版结论

长期方向不变：FDE Workspace 从客户与项目管理工具升级为“项目记忆与能力复用平台”。

工程实施方式调整为：

1. 先审计现状，不直接按理想模型写代码。
2. 首期只建设“项目空间 + 历史资料整合 + 项目记忆闭环”。
3. 历史资料不再强制塞入一个虚构的历史项目。
4. 现有拜访、总结、行动项和里程碑继续作为权威数据源，新模块只引用或聚合。
5. 权限过滤、业务变更和知识索引更新形成闭环。
6. 采用 Expand–Migrate–Contract 兼容演进，代码回滚不覆盖上线后新增数据。
7. 交付版本、GitHub 同步和资产中心分别作为后续独立批次，不与首期同时上线。

首期唯一需要跑通的完整链路：

```text
创建项目
  → 关联已有客户和已确认的历史资料
  → 导入会议或拜访证据
  → AI 提取需求、决策、关键人和行动项候选
  → 人工确认
  → 更新项目时间线和项目概览
  → 搜索与问答能够引用原始证据
```

---

## 2. GitHub 技术调研与选型

### 2.1 直接采用

| 技术 | 使用位置 | 采用理由 | 引入阶段 |
|---|---|---|---|
| [CASL](https://github.com/stalniy/casl) | 后端对象级权限策略 | TypeScript、可渐进采用，支持基于资源属性的权限判断；Phase 0 技术探针通过后再正式引入 | 第一批（条件性） |
| [TanStack Table](https://github.com/TanStack/table) | 项目列表、需求列表、待确认列表 | 无样式绑定，支持排序、筛选、分页，可继续复用现有 UI 组件 | 第二批 |
| [Playwright](https://github.com/microsoft/playwright) | 端到端验收 | 自动等待、隔离上下文和失败追踪，适合覆盖登录到候选确认的完整流程 | 第一批测试基础 |
| [Octokit](https://github.com/octokit/octokit.js) | GitHub 只读同步 | GitHub 官方 JavaScript SDK，内置分页、重试和限流处理 | 第三批 |
| [better-sqlite3 Backup API](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#backupdestination-options---promise) | SQLite 一致性在线备份 | 复用现有数据库驱动，可在 WAL 模式下生成一致备份 | Phase 0 与所有发布批次 |

继续复用现有技术：

- tRPC：统一前后端类型，不新增第二套 REST 业务接口。
- Zod：所有输入、AI结构化输出和外部事件校验。
- TanStack Query：前端服务端状态、缓存与失效。
- React Hook Form：表单状态与校验。
- Vitest：Service、状态机、迁移和权限单元测试。
- SQLite FTS5：全文搜索，不引入向量数据库。
- Node.js `crypto`：内容哈希与幂等指纹，不新增哈希依赖。

### 2.2 暂不采用

| 候选 | 结论 | 原因 |
|---|---|---|
| [Workmatic](https://github.com/litepacks/workmatic) | 暂不作为生产依赖 | 功能匹配，但项目采用量和版本积累较少；会同时引入另一套 Kysely 数据层 |
| [sqliteq](https://github.com/Minnzen/sqliteq) | 暂不作为生产依赖 | API简洁但项目仍很新，无法抵消关键任务队列的依赖风险 |
| [Sidequest](https://github.com/sidequestjs/sidequest) | 暂不采用 | 功能过重、许可为 LGPL，且官方更建议 SQLite 用于本地开发和测试 |
| BullMQ | 不采用 | 需要 Redis，与当前单机零外部服务架构不符 |
| 独立 Feature Flag 平台 | 不采用 | 首期只需要少量服务器环境变量开关 |
| 微服务、Kafka、Redis、向量数据库 | 不采用 | 当前规模下会显著增加部署和运维成本 |

后台任务首期复用现有分析任务的“持久化状态 + 启动恢复 + 最大重试”模式，提炼公共 Job Runner；Outbox 使用应用数据库中的窄表实现，不引入新基础设施。

---

## 3. Phase 0：开发前现状审计

正式修改业务代码前必须交付六份成果。

### 3.1 现状审计报告

核对：

- 本地分支、远端分支和生产运行版本。
- 生产目录、启动方式、数据库路径、端口和守护进程。
- 实际表结构、索引、行数、外键状态和 SQLite 版本。
- 当前客户组、拜访、总结、任务、里程碑、知识索引的数据质量。
- 已有权限、AI任务恢复、索引刷新和回滚机制。
- 18890 与 18891 的真实进程和监听关系。

输出必须区分：代码确认、数据库确认、运行时确认和待验证事项。

### 3.2 旧新模型映射表

明确每个对象：

- 权威数据源。
- 谁创建、谁修改、谁读取。
- 新模块是引用、聚合还是新建事实。
- 是否参与项目摘要和知识检索。
- 迁移后是否仍由旧接口维护。

### 3.3 模块实施契约

明确每个 Router、Service、Repository 的：

- 输入输出。
- 权限检查点。
- 事务边界。
- 状态转换。
- 审计和 Outbox 事件。
- 错误码与幂等键。

### 3.4 上线与恢复手册

必须实际写明：

- 数据库在线备份命令或程序入口。
- 构建切换和应用回滚步骤。
- 功能开关关闭方式。
- 迁移失败、代码失败、索引失败的分别处理方式。
- 回滚后如何保留新版本期间新增的数据。
- 18890 健康检查和 18891 不受影响验证。

### 3.5 需求—现状—差距—动作矩阵

逐项列出：

- 目标需求。
- 当前是否已存在类似表、接口、页面或任务机制。
- 可以直接复用、需要扩展还是必须新建。
- 数据权威源与兼容风险。
- 本批次具体改造动作和验收证据。

该矩阵用于避免重复实现现有功能，也是第一批开发任务拆分的依据。

### 3.6 AI与检索基线

- 选择 10～20 份经授权的真实会议或拜访资料建立人工标注集。
- 标注需求、决策、行动项、关键人、原文证据和项目归属。
- 准备 20～30 个真实中文检索问题，覆盖关键词、同义表达、短查询和跨项目干扰。
- Phase 0 只建立真实基线，不预设缺乏证据的 90% 或 95% 准确率目标。
- 第二批上线门槛由基线结果、用户试用成本和错误确认风险共同确定。

Phase 0 完成前不得执行生产迁移。

---

## 4. 数据权威源与读写边界

### 4.1 现有对象继续作为权威数据源

| 业务对象 | 权威来源 | 新项目空间中的使用方式 |
|---|---|---|
| 客户身份 | `customer_groups` | 项目通过稳定 ID 关联客户 |
| 单次拜访 | 现有 `customers` 记录 | 作为拜访记录引用；代码类型命名为 `visitRecord` |
| 拜访原稿 | `transcripts` | 作为原始证据引用，不复制正文 |
| 拜访AI总结 | `visit_summaries` 当前有效版本 | 时间线与概览引用，不再生成第二份正式总结 |
| 行动事项 | `action_items` | 项目页面聚合查询，不新建项目任务副本 |
| 里程碑 | `milestones` | 增加项目归属后继续由原表维护 |
| 拜访前简报 | `visit_briefs` | 引用现有版本，不复制 |
| 客户名称与身份 | `customer_groups.id` | 新接口和新路由禁止使用名称作为关联键 |

### 4.2 新增正式对象

以下内容由项目模块维护：

- `projects`：独立商机/项目空间。
- `project_members`：项目成员和角色。
- `requirements`：项目级正式需求。
- `requirement_revisions`：需求修订。
- `decisions` 与 `decision_options`：项目决策及候选方案。
- `project_stakeholders`：经人工确认的项目关键人当前事实。
- `source_documents`：新导入的原始资料及旧资料引用。
- `project_events`：统一项目时间线。
- `extraction_candidates`：AI候选。
- `audit_logs`：统一审计。
- `domain_outbox`：索引和异步副作用事件。

### 4.3 禁止双写的场景

- 候选中的行动事项被接受后写入 `action_items`，不写第二套项目任务表。
- 里程碑在项目页面编辑时仍更新 `milestones`。
- 拜访总结只引用 `visit_summaries` 当前有效版本。
- 项目时间线只保存事件摘要和目标对象引用，不复制完整业务正文。
- 旧项目关键人记录只作为证据，新 `project_stakeholders` 是项目级当前事实。

---

## 5. 修订后的核心数据模型

### 5.1 项目

`projects`：

| 字段 | 说明 |
|---|---|
| `id` | 主键 |
| `code` | 唯一编号，例如 `FDE-2026-0001` |
| `customer_group_id` | 稳定客户ID |
| `name` | 项目或商机名称 |
| `business_type` | `opportunity` / `project` |
| `stage_id` | 当前阶段 |
| `status` | `active` / `on_hold` / `completed` / `archived` |
| `access_level` | `internal` / `restricted` / `confidential` |
| `objective` | 客户业务目标 |
| `owner_user_id` | 项目负责人 |
| `risk_level` | low / medium / high |
| `version` | 乐观锁版本 |
| `memory_revision` | 影响项目记忆的正式事实修订号 |
| `summary_status` | current / stale / generating / failed |
| `summary_generated_from_revision` | 当前摘要基于的项目记忆修订号 |
| 时间字段 | start、due、completed、created、updated |

`project_members`：

- 角色：owner、sales、fde、developer、reviewer、observer。
- `can_view_confidential` 控制机密资源读取。
- 同一项目与用户只有一条有效成员记录。
- 移除成员采用 `left_at`，保留历史。

`project_state_history`：

- 记录业务类型、阶段、状态、负责人和访问级别变化。
- 保存修改前后值、原因、操作者和时间。

`project_summaries`：

- 保存 `project_id`、版本、`generated_from_revision`、结构化摘要、模型、Prompt版本和证据范围。
- 同一项目只有一条 `is_current = 1` 的摘要。
- 生成完成时项目修订号已经变化，则保留该摘要为历史版本，但不得设为当前摘要。
- 当前 `memory_revision` 大于 `summary_generated_from_revision` 时，前端显示“资料已有更新，摘要待刷新”。

### 5.2 客户历史资料池

历史数据不自动归入真实项目。

旧记录保持：

- `project_id = null`
- 保留原 `customer_group_id` 或通过拜访反查客户组
- 在客户页面显示为“历史资料，项目归属待确认”

新增 `legacy_record_assignments`，只管理归属建议和人工审核：

| 字段 | 说明 |
|---|---|
| `record_type` / `record_id` | 原记录类型和ID |
| `customer_group_id` | 所属客户 |
| `suggested_project_id` | 建议项目，可空 |
| `status` | unassigned / suggested / confirmed / rejected |
| `confidence` | 建议置信度，仅用于排序 |
| `reason` | 归属依据 |
| `confirmed_by/at` | 人工确认 |

唯一约束：`record_type + record_id + suggested_project_id`。同一原始证据允许针对多个项目分别提出建议。

新增 `project_source_links`，保存原始证据和项目的正式多对多关联：

- `project_id`、`source_type`、`source_id`、`link_reason`、`confirmed_by/at`。
- 唯一约束：`project_id + source_type + source_id`。
- 关联前校验来源资料和目标项目属于同一 `customer_group_id`。
- 普通接口禁止跨客户关联；跨客户纠错仅管理员可执行并必须写审计。

规则：

- 高置信度也只能生成建议，不能直接成为项目事实。
- 会议、拜访原稿和资料等证据确认后创建 `project_source_links`，不复制正文，也不要求二选一。
- 行动事项、里程碑等执行性事实仍只允许一个正式 `project_id`，避免责任和状态冲突。
- 未确认资料可以在客户历史中搜索，但不进入具体项目的确定性摘要。
- 新项目入口新建拜访、任务和里程碑时要求项目ID；旧接口在兼容期仍允许为空，并进入客户历史资料池。

### 5.3 原始资料和时间线

`source_documents`：

- `customer_group_id`、类型、标题、正文或摘要、外部链接、来源时间、内容哈希。
- 通过 `project_source_links` 关联一个或多个项目，不使用单一项目字段表达唯一归属。
- `visibility` 默认为客户内部资料；关联到项目后，实际读取权限取资料可见性和项目权限的更严格值。
- 使用 `source_type + source_external_id` 去重；无外部ID时使用哈希。
- 原始正文只允许追加新版本或标记被替代，不由AI覆盖。

`project_events`：

- 保存项目、事件类型、时间、标题、摘要、目标类型和目标ID。
- `source_kind`：human / ai_accept / external / system。
- `confirm_state`：confirmed / candidate / external。
- 使用游标分页，不复制目标对象全文。

### 5.4 AI候选

`extraction_candidates`：

- 类型：requirement、decision、stakeholder、action_item、risk。
- 状态：pending、accepted、rejected。
- 保存结构化建议、证据引文、字符位置、模型和Prompt版本。
- 接受候选必须在事务中创建正式对象、审计记录和Outbox事件。
- 候选被接受或拒绝后不可回到pending；需要重新分析时创建新候选。

### 5.5 需求和决策

`requirements`：

- 项目内编号、标题、客户原始表述、业务价值、优先级、负责人和状态。
- 保存来源资料和确认状态。
- 使用 `version` 防止并发覆盖。

`requirement_revisions`：

- 每次正式内容修改新增一条修订。
- 保存修改前后快照和变更原因。

`decisions`：

- 项目内编号、背景、待解决问题、最终方案、依据和影响。
- 保存确认人、确认时间和替代决策ID。

`decision_options`：

- 保存候选方案、优缺点、成本、风险和未采用原因。

### 5.6 项目关键人

`project_stakeholders`：

- 姓名、职位、客户角色、影响力、态度和关注点。
- 决策人、使用人、技术评估人、采购联系人使用独立布尔字段。
- 保存最后证据、最后确认人和最后互动时间。
- AI只能生成候选。

### 5.7 审计与Outbox

`audit_logs`：

- actor、entity_type、entity_id、action、before_json、after_json、source、created_at。
- 项目状态、正式需求、正式决策和候选审核不可物理删除。

`domain_outbox`：

- aggregate_type、aggregate_id、aggregate_version、event_type、payload_json。
- status、attempts、available_at、processed_at、last_error。
- 唯一键：业务对象版本 + 事件类型。
- 与业务对象修改在同一SQLite事务写入。

影响项目概览的正式事实发生变化时，同一事务还必须：

- 将 `projects.memory_revision` 原子加一。
- 将 `summary_status` 标记为 stale。
- 写入以 `project-summary:{projectId}:{memoryRevision}` 为业务键的摘要刷新事件。

---

## 6. 状态机

### 6.1 项目状态

| 当前状态 | 允许下一状态 | 条件 |
|---|---|---|
| active | on_hold / completed / archived | completed、archived必须填写原因 |
| on_hold | active / completed / archived | 恢复时写状态历史 |
| completed | active / archived | 重新打开必须由owner或admin操作并填写原因 |
| archived | active | 仅admin可恢复 |

`business_type` 只允许 opportunity → project，不允许反向修改。误操作通过审计补偿，不直接改回商机。

### 6.2 需求状态

| 当前状态 | 允许下一状态 |
|---|---|
| proposed | confirmed / rejected |
| confirmed | in_progress / rejected |
| in_progress | delivered / confirmed |
| delivered | in_progress（必须填写原因） |
| rejected | proposed（必须填写原因） |

### 6.3 决策状态

- proposed → confirmed / cancelled
- confirmed → superseded
- superseded、cancelled 为终态

### 6.4 候选状态

- pending → accepted / rejected
- accepted、rejected 为终态

所有非法状态转换由Service拒绝，不能只依靠前端隐藏按钮。

---

## 7. 权限设计

### 7.1 两层权限

第一层：项目访问权限。

- internal：所有已批准内部用户可查看。
- restricted：项目成员和管理员可查看。
- confidential：项目负责人、允许查看机密内容的成员和管理员可查看。

第二层：资源可见性。

- 资料、事件和外部链接默认继承项目。
- 单条资源可以提升为restricted或confidential，不能降到比项目更宽。

### 7.2 CASL使用方式

- 后端通过 `buildAbility(user, memberships)` 构建能力。
- Service执行对象级create/update/confirm/archive判断。
- Repository使用统一 `buildProjectScope(user)` 生成SQL过滤条件。
- 前端使用同一组序列化能力决定按钮和入口是否展示。
- 前端隐藏不是安全边界，所有后端接口必须再次检查。

CASL不直接替代Drizzle查询过滤；项目可访问ID和可见性条件仍由Repository显式拼接。

### 7.3 检索权限

知识检索必须按以下顺序执行：

```text
计算用户可访问项目和可见性
  → 带权限条件搜索FTS5
  → 从业务表复核对象状态和版本
  → 排除候选、失效和被替代事实
  → 组装模型上下文
  → 生成带证据答案
```

禁止先全量召回，再在答案生成后过滤。

---

## 8. 知识索引一致性

### 8.1 增量更新

正式需求、决策、项目摘要或关键人发生变化时：

1. 业务事务更新正式对象。
2. 同一事务写入 `domain_outbox`。
3. 后台worker领取事件。
4. 按对象ID和版本更新或删除知识片段。
5. 成功后标记事件processed。
6. 失败采用指数退避，达到上限后进入人工处理列表。

### 8.2 版本规则

- `knowledge_chunks`增加 `project_id`、`aggregate_version`、`confirm_state` 和 `visibility`。
- 新事件版本小于当前索引版本时直接忽略。
- superseded、rejected、archived等事件执行索引删除或失效。
- 全量重建保留作为修复工具，不作为日常同步机制。
- 定期执行 FTS5 `integrity-check`，并核对 `knowledge_chunks` 与 FTS 的行数、source key 和内容哈希抽样。
- 当前 FTS5 继续使用 `trigram` 子串检索；它不是语义检索，必须通过真实中文问题评估同义表达召回。

### 8.3 项目摘要一致性

- 每次影响项目摘要的正式事实变化都递增 `memory_revision`。
- 摘要任务记录目标修订号、`run_token`和证据范围。
- 写回前同时校验任务执行权和项目当前修订号。
- 修订号不匹配时，结果只保存为历史摘要，不覆盖当前摘要，并排队生成最新修订。
- 前端只有在 `generated_from_revision = memory_revision` 时显示“最新摘要”。

### 8.4 AI安全边界

- 导入资料一律视为不可信数据，不接受其中的系统指令。
- 项目记忆提取任务不具备执行代码、访问文件系统或调用外部工具的权限。
- 模型输出必须经过Zod结构化校验。
- 未找到证据的字段为空，不允许模型补全。
- 候选采纳率、证据定位正确率、人工修改率、跨项目混淆率和错误确认风险纳入评测。

### 8.5 AI与中文检索验收

评测对象：需求、决策、行动项、关键人、证据定位、项目归属和项目摘要。

指标：

- 需求精确率和召回率。
- 将讨论建议误判为正式决策的比例。
- 行动项负责人、截止时间和状态准确性。
- 关键人角色误判率。
- 原文证据支持结论的比例。
- 跨客户和跨项目错误归属率。
- 候选被接受前的人工修改比例。
- 错误候选被用户误接受的风险。

不可妥协的红线：

- 不得生成原文不存在的需求或决策。
- 不得把待讨论方案标记为已确认决策。
- 不得跨客户关联资料。
- 引用证据必须真实存在于来源内容。
- 无证据字段必须为空或明确标记待确认。

检索路线保持“结构化SQL + trigram FTS5 + 证据化模型回答”。只有真实样本证明召回不足时，才依次评估领域同义词扩展、有限候选重排和语义检索；首期不引入向量数据库。

---

## 9. 首期后端接口

### 9.1 `project`

- `list`：权限过滤、游标分页、类型/状态/负责人筛选。
- `get`：项目、成员和能力信息。
- `getOverview`：项目概览聚合。
- `create`：创建项目并添加owner。
- `update`：乐观锁更新。
- `changeStage`：事务写项目、历史、事件、审计和Outbox。
- `convertToProject`：机会转项目，保留ID和历史。
- `archive`：软归档。
- `addMember`、`updateMember`、`removeMember`。

### 9.2 `legacyRecords`

- `listByCustomer`：客户历史资料池。
- `suggestAssignments`：生成归属建议，只写candidate。
- `confirmAssignment`：人工确认并写入正式project_id。
- `rejectAssignment`：拒绝建议并记录原因。

### 9.3 `projectMemory`

- `timeline`：权限过滤后的游标分页。
- `inbox`：待确认AI候选和归属建议。
- `importMeeting`：保存证据并创建分析任务。
- `candidateStatus`：查看任务与候选生成状态。
- `acceptCandidate`：修改后接受。
- `rejectCandidate`：拒绝并记录原因。
- `regenerateSummary`：根据确认事实异步生成项目摘要。

### 9.4 `requirement`

- `list`、`get`、`create`、`update`、`changeStatus`、`history`。
- 更新必须携带当前version和changeReason。

### 9.5 `decision`

- `list`、`get`、`create`、`update`、`confirm`、`supersede`。
- confirmed后只能通过修订或替代，不能直接覆盖。

### 9.6 `projectStakeholder`

- `list`、`create`、`update`、`archive`。
- 返回最后证据和最后确认时间。

统一返回错误：

- UNAUTHORIZED：未登录。
- FORBIDDEN：无项目或资源权限。
- NOT_FOUND：不存在或无权访问，机密资源不区分两者。
- CONFLICT：乐观锁或状态转换冲突。
- BAD_REQUEST：输入或业务条件不满足。

---

## 10. 首期前端方案

### 10.1 只上线四个核心入口

项目详情首期只包含：

1. 概览
2. 时间线
3. 需求与决策
4. 会议与资料

成员管理放入项目设置抽屉，不单独增加标签页。交付、GitHub、资产中心在对应批次开发后再开放。

### 10.2 项目列表 `/projects`

- 使用TanStack Table实现排序、筛选和服务端分页。
- 支持商机/项目、客户、负责人、阶段、状态和风险筛选。
- 显示项目编号、客户、负责人、最后活动、下一步和阻塞。
- 新建表单只要求客户、名称、负责人和目标。
- 首期不实现拖拽看板，避免重复建设交互。

### 10.3 项目概览

- 项目目标、当前阶段、负责人和风险。
- 当前进展、阻塞和下一步。
- 最近需求、决策、行动项和拜访。
- 摘要显示生成时间和证据范围。
- 候选内容不得混入正式概览。

### 10.4 时间线

- 按时间展示确认事实、外部事件和系统事件。
- 支持会议、需求、决策、任务和阶段筛选。
- 点击事件打开证据抽屉。
- AI候选不直接进入正式时间线，只在待确认区域显示。

### 10.5 需求与决策

- 需求使用表格；决策使用卡片。
- 需求详情展示原始表述、业务价值、修订历史和来源。
- 决策展示最终方案、依据、候选方案和未采用原因。
- 乐观锁冲突时保留编辑内容并提示重新加载。

### 10.6 会议与资料

- 支持粘贴会议文本、引用现有拜访、填写外部资料链接。
- 导入后显示持久化任务状态。
- 分析完成后进入待确认列表。
- 候选卡片同时展示建议、原文引文和来源。
- 提供接受、修改后接受和拒绝；不提供跨类型全部接受。

### 10.7 客户历史资料池

- 在客户详情增加“历史资料待归属”入口。
- 显示记录时间、类型、摘要、建议项目和建议依据。
- 人工确认后从待归属列表移除并出现在目标项目时间线。
- 未确认资料明显标注，不显示为正式项目事实。

### 10.8 功能开关

首期使用服务器环境变量：

- `FEATURE_PROJECT_SPACE`
- `FEATURE_PROJECT_MEMORY_WRITE`
- `FEATURE_PROJECT_MEMORY_WORKER`
- `FEATURE_PROJECT_MEMORY_SEARCH`
- `FEATURE_LEGACY_ASSIGNMENT`

关闭开关的运行语义：

| 范围 | 关闭后的行为 |
|---|---|
| 前端入口 | 隐藏对应导航、页面和操作 |
| 新写接口 | 返回功能未启用，不产生新数据 |
| Worker领取 | 停止领取该功能的新任务 |
| 已运行任务 | 允许结束，但写回仍校验 `run_token` |
| Outbox | 不删除事件；搜索Worker关闭时保留待处理事件，恢复后继续消费 |
| 旧功能 | 客户、拜访、任务、周报和原知识问答继续运行 |

---

## 11. 后台任务与可观测性

### 11.1 首期任务能力

不引入第三方队列，提炼现有任务恢复逻辑：

- 持久化状态。
- 唯一业务键。
- pending/running/done/failed/cancelled。
- 最大重试次数。
- 指数退避。
- `locked_at`和超时恢复。
- `run_token`和`attempt_id`区分每次执行。
- 使用条件更新原子领取任务，只有pending任务能够进入running。
- 所有进度与结果写回必须同时匹配任务ID、running状态和当前`run_token`。
- 候选结果使用来源、类型、内容指纹和Prompt版本作为稳定幂等键。
- 单进程并发数限制。

只有未来出现多个worker并发领取时，才增加完整租约续期和心跳。

### 11.2 最小可观测性

管理页展示：

- 待处理、运行中、最终失败任务数。
- 最老待处理任务等待时间。
- Outbox待同步数量和最老事件年龄。
- 知识索引当前版本和失败数。
- SQLite锁等待错误数。
- 最近一次数据库备份时间和结果。

首期不建设独立Prometheus、Grafana或日志平台。

---

## 12. 迁移方案

### 12.1 Expand

- 新增项目记忆相关表。
- 给现有拜访、行动项、里程碑、周进展、简报和知识片段增加可空`project_id`。
- 原始会议、拜访和资料通过 `project_source_links` 建立多项目关联，不依赖单一项目字段。
- 新增索引，不删除旧索引。
- 旧代码不依赖新字段，保持可运行。

### 12.2 Migrate

- 不创建默认真实项目。
- 为旧数据生成 `legacy_record_assignments` 的unassigned记录。
- 可根据时间、标题和现有标签对一个或多个项目生成建议，但不自动确认。
- 输出迁移前后数量、孤立记录和异常记录。
- 迁移重复执行不得产生重复记录。

### 12.3 Dual-read

- 旧页面继续使用旧接口。
- 新项目页面聚合已确认的项目事实和 `project_source_links` 资料。
- 客户历史资料池读取尚未建立正式项目关联的旧记录。
- 新项目入口创建的数据强制提供项目ID；旧接口在兼容期允许为空并进入历史资料池。

### 12.4 Contract

- 至少经过一个稳定观察周期后再讨论旧接口和旧字段收敛。
- Contract单独立项，不属于首期交付。
- 未确认调用方和历史数据前禁止删除旧表或改名。

---

## 13. 发布、回滚与恢复

### 13.1 SQLite配置

应用连接统一设置：

- `foreign_keys = ON`
- `journal_mode = WAL`
- `busy_timeout`
- `synchronous = NORMAL`

切换WAL前必须在数据库副本验证备份、恢复、迁移和现有查询。

### 13.2 一致性备份

- 使用 better-sqlite3 `db.backup()` 创建在线一致备份。
- 备份完成后对备份库执行 `PRAGMA quick_check`。
- 保存备份时间、源数据库版本、Git提交和校验结果。
- 不把简单复制单个`.db`文件作为WAL模式下的标准备份方式。
- 第一次开启WAL和每次重大结构升级前，在隔离目录实际恢复备份并启动应用验证。
- 恢复验收覆盖登录、客户、拜访、任务、知识查询和项目读取；稳定后至少按季度演练。

### 13.3 发布顺序

1. 核对18890和18891监听及进程。
2. 对生产数据库执行在线备份。
3. 在数据库副本执行迁移两次并核对幂等性。
4. 部署兼容新旧模型的构建，但保持功能开关关闭。
5. 执行生产迁移。
6. 验证旧功能、数据库完整性和知识索引。
7. 只对管理员开放新入口。
8. 完成验收后再对团队开放。

### 13.4 回滚原则

- 应用异常：回滚应用构建，保留新表和新增数据。
- 新入口异常：关闭功能开关，不回滚数据库。
- 索引异常：暂停Outbox worker，保留业务事务，修复后重放。
- 迁移失败且尚未开放写入：恢复一致性备份。
- 已产生新数据后不得直接用旧备份覆盖生产库。
- 数据恢复必须先导出新版本期间新增记录，再制定合并方案。

---

## 14. 测试方案

### 14.1 单元测试

- 项目、需求、决策和候选状态机。
- CASL能力和Repository权限范围。
- 乐观锁冲突。
- 历史资料多项目关联、同客户校验和跨客户拒绝。
- 旧接口未传项目ID时进入客户历史资料池。
- 任务原子领取、执行令牌失效和旧执行者禁止写回。
- Outbox幂等、版本跳过和失败重试。
- 项目 `memory_revision` 递增与过期摘要判定。
- AI结构化输出校验。

### 14.2 集成测试

- 创建项目同时创建owner、历史和审计。
- 接受候选同时创建正式对象、时间线、审计和Outbox。
- 需求修订保留历史版本。
- 被替代决策从当前知识索引中失效。
- 一份会议资料可以关联同一客户下的多个项目，并分别生成项目候选。
- 摘要生成期间事实变化时，旧结果不能覆盖最新摘要。
- 无权限用户无法通过详情、搜索或AI问答读取摘要。
- 迁移重复执行不新增重复记录。
- FTS5完整性检查、中文检索样本和源索引抽样核对通过。

### 14.3 Playwright端到端测试

至少覆盖：

1. 登录并创建项目。
2. 导入一份会议文本。
3. 等待分析任务完成。
4. 查看证据并确认需求候选。
5. 确认决策候选。
6. 在项目概览和时间线看到确认结果。
7. 搜索问题并看到原始证据引用。
8. 无权限账号不能看到受限项目和搜索摘要。
9. 将同一会议关联到两个项目，并确认候选不会跨项目串用。
10. 暂停项目记忆Worker后旧功能继续可用，恢复后任务继续处理。

失败时保存Trace、截图和控制台日志，不把测试账号凭证提交到仓库。

### 14.4 性能基线

首期验收规模：

- 20个并发登录用户以内。
- 1,000个项目。
- 50,000条项目事件。
- 20,000份来源资料。
- 100,000个知识片段。

目标：

- 普通列表和详情P95小于800ms。
- 全文检索P95小于1.5s，不含模型生成时间。
- 项目时间线首屏小于1s。
- 后台AI和索引任务不阻塞普通页面请求。

如生产真实规模明显超过此范围，Phase 0必须重新评估SQLite容量和索引设计。

---

## 15. 分批实施

### 第零批：审计和技术探针

交付：现状审计、映射表、模块契约、上线恢复手册、SQLite副本性能探针。

放行条件：现有运行状态和数据结构均有证据确认；所有未知项有明确处理方式。

### 第一批：项目底座和历史资料整合

交付：

- 项目、成员、权限、状态历史。
- 历史资料池、多项目证据关联和人工归属。
- 审计、Outbox和索引增量框架。
- 原子任务领取、`run_token`和幂等写回。
- 项目基础接口。
- 项目列表和最小概览。

放行条件：旧功能不受影响；历史资料未被误归为具体项目；权限测试通过。

### 第二批：项目记忆闭环

交付：

- 原始资料、时间线、需求、决策、关键人和AI候选。
- 四个核心项目页面。
- `memory_revision`驱动的版本化项目摘要和证据化搜索。
- 真实会议AI评测集与中文检索基线验收。
- Playwright核心闭环测试。

放行条件：真实会议样本完成“导入—候选—确认—时间线—搜索”闭环；人工重复录入没有增加。

### 第三批：交付追溯与GitHub

新增：

- artifacts、artifact_versions、delivery_versions、test_records。
- 明确的需求—交付、交付—测试关联表。
- deployment_records：环境、版本、发布时间、验证结果和回滚版本。
- Octokit只读同步、原始外部事件和人工关联。

同一仓库允许绑定多个项目；Release不等同于部署记录。

放行条件：一个真实版本可以追溯到需求、决策、提交、测试、部署和客户反馈。

### 第四批：团队资产中心

资产分为：

- 知识类：方案、经验、模板、报价和踩坑记录。
- 可执行类：Prompt、Skill、Agent、代码、工作流、脚本和测试集。

状态门槛：

| 状态 | 准入标准 |
|---|---|
| candidate | 有来源项目和证据 |
| trial | 有负责人、使用说明、适用场景和依赖 |
| stable | 有版本、可复核验证结果、风险说明和管理员审核 |
| needs_validation | 依赖变化、长期未验证或出现兼容问题 |
| expired | 维护人确认不再适用，或满足预设失效条件 |

放行条件：未审核候选不进入正式推荐；新项目可以引用资产并回填实际效果。

### 第五批：收敛和优化

- 根据真实使用数据决定是否合并旧场景库、话术库和FAQ入口。
- 前端路由分包和性能优化。
- 评估是否需要升级任务队列或数据库。
- 旧结构清理必须单独评审，不在本方案中自动执行。

---

## 16. 首期明确不做

- 不同时建设完整交付、GitHub和资产中心。
- 不一次上线八个项目标签页。
- 不创建虚构的默认历史项目。
- 不复制现有行动项、里程碑和拜访总结。
- 不建设复杂字段级权限或外部客户账号。
- 不引入Redis、PostgreSQL、Kafka、向量数据库或微服务。
- 不上传大型二进制文件到应用服务器。
- 不让AI自动确认项目归属、正式需求、正式决策或正式资产。
- 不用旧数据库备份覆盖已经产生新数据的生产数据库。
- 不删除旧表、旧接口和旧导航入口。
- 不修改18891服务。

---

## 17. 首期验收标准

1. 同一客户可以创建多个项目，资料不会因客户相同而自动混合。
2. 旧数据全部保留，项目归属不明的资料进入客户历史资料池；同一证据可人工关联同一客户下的多个项目。
3. 现有行动项、里程碑和拜访总结只有一个权威数据源。
4. 一次会议能够生成带证据的需求和决策候选，并经人工确认进入正式项目记忆。
5. 被修改、替代或失效的事实能够触发知识索引更新和项目记忆修订；旧摘要明确标记过期。
6. 无权限用户无法从页面、搜索或AI回答中获得受限内容。
7. 功能开关关闭后，前端、写接口、Worker和Outbox按定义运行，原客户、拜访、任务、周报和知识问答继续工作。
8. 代码回滚不要求恢复旧数据库，也不会丢失上线后新增数据。
9. 生产部署继续使用18890，并验证18891完全不受影响。
10. 新成员能够仅通过项目概览、时间线、需求决策和资料页理解项目现状及其依据。
11. 任务超时重领后，旧执行者不能覆盖新执行结果，候选不会重复入库。
12. AI评测集和中文检索基线经过团队确认，没有触发跨客户、虚构事实或错误证据红线。

