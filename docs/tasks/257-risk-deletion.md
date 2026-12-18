# #257 单条风险删除

本轮功能开发需同步按本文整理架构，要求持续生效。约束来源：`C:/Users/Lxyand/Downloads/功能开发随同架构重构-Codex执行要求.md`。

## 基线和协作
- 原始开发基线 `98f9d11f3df51fd02bb257c2b7bb6202d29b360d`，独立分支 `codex/lxyand1-257-risk-delete`，工作树 `E:/FDE project station/worktrees/issue-257/fde_v2`。
- 与 #255 一致，通过普通 merge 带入第一批 #261 `c8d601387f90f225bd7d3d96ea4d95a801e7cacc`；该提交包含 #259 `dfb73c719f2ab55a45fa645ae6b3b57812dc1dcf`、#260 `01d69c45e883ac175cc4d6482dcedcd121627fd3`。#260 后续 `f1bd6ecce1daf82f31b2c51aa215b07e6ec4c5fc` 与原人员提交同树。
- #255 提供状态与统计前置 `1d9b2edb97adb004b699767f4184bc0bcaa0bb71`、UI 前置 `f3f909d8b9211f2b6a921d3b08c07ba1a8ebd239`。普通 merge 后 #257 顺序接删除组件、procedure 与有效过滤，不重复实现状态统计。
- #254/#256 同意 #257 唯一负责本批删除字段、图片版本联动、删除清理及第14步初始化升级。第一批合入后继续同步最新开发分支，重新核对实际差异和候选。依赖旧 CI 仅是历史证据。

## 删除和附件契约
`projectRisk.deletionPreview` 只读当前对象、版本及影响数量；`delete` 需当前有效账号及项目 manage 权限，与其他结构性删除一致，风险负责人并不自动获得删除权。请求携带 projectId/riskId/expectedVersion/operationId；确认期间内容、人员、图片状态变化均使旧版本拒绝。关闭风险仍是有效记录，不作删除。

`deleteRisk` 应用只经仓储最小接口编排；`db/repositories/project-risk/riskDeletion.ts` 独占原始 IMMEDIATE 事务/SQL。deletedAt/deletedBy/version、图片retire、审计、事件回执、项目memoryRevision与Outbox共同提交。保留风险编号、正文、owner和协作关联历史，当前列表/人员/统计以父deletedAt为空过滤。旧编辑、状态、人员、图片读写/恢复、AI更新/挂接均拒绝删除对象；AI历史和时间线标明已删除。

回执复用 #253/#255 resolveRiskOperation/riskOperationKey，权限检查先于回放；完全相同重试仅确认原删除，改变请求冲突。普通新增回执指向已删除风险也拒绝，不能伪装新增成功或复活。

复用 #256 retireRiskImages、image/file intent 记录和单文件清理。事务后按捕获的意图逐个清理，未过期上传租约暂不清理，失败不撤销已完成数据库删除。列表外 RiskDeletionCleanup 从服务端读取待清理项目，manage 用户可显式重试；无自动清理worker承诺。保留的是历史元数据，不保证删除后仍可查看图片二进制。迟到上传补偿不会改变删除墓碑版本。图片插入或实际state转换递增有效父风险版本，回放/租约/clearedAt不增。

当前事实搜索SQL迁入 db/repositories/project/projectMemorySearch.ts，旧服务仅兼容重导出；检索时再次核对有效父对象，防止旧索引复活风险。当前AI快照过滤删除风险，历史候选不删除。

## 升级与验证
原13步SQL、顺序、hash及10/11步来源保留，仅尾追加risk-deletion.sql。登记13步来源manifest `cb1d0d2ba22b595c2956860c47e5e92ec54119e70e79509925cbabdd79622118`。生成器对旧快照剥离新增风险删除列，生成第14步增量；正式生成一致性在隔离CI核对。已托管库通过现有显式停写确认的upgrade链升级，无运行时偷偷ALTER；未知/未登记库仍拒绝，不扩大生产兼容声明。打包按manifest自动带入SQL，无package/lock或构建脚本调整。

新增 riskDeletion HTTP/SQLite、risk-deletion 浏览器用例覆盖权限、版本、故障回滚、精确重试、第二账号/最后一条、关联历史、AI标记、旧入口拒绝、文件失败恢复、在途上传，以及编辑→人员→图片→关闭/重开→删除。浏览器覆盖1440/1024/390/375、确认取消、冲突和丢响应；实际结果以PR当前head/base/candidate的隔离CI为准。代码编写和静态检查不等于执行通过。

本任务不合并、部署或操作真实账号/业务库/附件。非作者评审及人工业务验收另行记录。

## 第一批合入后复核

2026-12-09重新读取GitHub：#259实际合入98f9d11f3df51fd02bb257c2b7bb6202d29b360d，#260实际合入94157ba0fde70818286f18108eda84df7865723d，#261实际合入b635d9eedf509df3400622679adae90109727bb5（来源fa1ee805ca7134880d5f4ae6415d9a21b42c78af）。本分支已普通merge最新origin/dev-architecture b635d9e；原临时依赖保留为历史记录，不再列第一批为未合入依赖。当前仍有#255/PR#265状态统计前置依赖，最新426ebe82ef7d2fe6ebcd9f54a08c976a1ac1dfb1已普通merge。最终CI须绑定此后实际head/base/candidate。

历史未知非closed状态继续计为未关闭，写入枚举保持open/mitigating/closed；沿用#255统一isUnclosedRiskStatus/riskCounts，不在删除侧重建计数。删除有效过滤仍唯一在riskQueries。

图片容量延续#256按逻辑图片size计一次的额度契约：当前行或任一历史文件意图尚待清理时保留额度，全部清理后释放；它不表示磁盘上历史副本的精确总字节，物理磁盘防护仍由存储层执行。

## #220 合入后的升级链整合

最新开发基线 ce1affb33673681024d50e6b856cf74001e8f383 已合入 #220 材料登记。此前本单第14步为未合入候选，现保留开发分支已合入的前14步及全部SQL字节，将风险删除尾追加为第15步。当前baselineId为fde-core-20261209-risk-materials-deletion-v1，材料14步来源清单SHA-256为465fca6460f7d24564606317d050e223c428b8e76e15b63126d95d1611fa3f4c；10/11/13步来源继续保留。新固定字节fixture验证14→15升级、原材料跨进程读取、账号及sidecar不变、重复执行与原恢复点可校验；双方已有升级与SQL校验测试均保留。四处冲突由#257唯一整合，#255不并改，正式测试仅隔离CI，结果绑定本次新候选。
