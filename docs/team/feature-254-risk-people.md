# 风险人员保存 #254

来源基线：`9a0b97b0aa7930b46e4e7601047a88be024dafaa`。
独立分支：`codex/lxyand1-254-risk-people`，目标 `dev-architecture`。

## 人员与权限契约

`projectRisk.people({projectId})` 在项目读取权限内返回 `eligible` 当前有效成员及 `risks`：风险编号、版本、主负责人和姓名、协作人编号及姓名。旧风险无协作关系时返回空数组。页面和导出使用同一服务端数据，旧浏览器名单只提示，不上传。

`projectRisk.assignPeople({riskId,expectedVersion,ownerUserId,collaboratorIds})` 仅允许项目管理者。IMMEDIATE 事务内重查当前账号、项目权限、成员资格与风险版本，去重、拒绝角色重叠后一起更新负责人、关联、风险版本、项目修订、审计、事件和 Outbox。不写描述、程度、状态、应对字段。新增/换角色必须当前成员且 approved；原有失效关系可原角色保留或移除，不允许重新分配。保留关系的 createdBy/createdAt 不变。

主负责人字段仍在 `projectRisks`；`projectRiskCollaborators` 使用 riskId/userId 唯一索引，并记录 projectId/创建人/时间。当前读取关联通过同项目风险父记录约束；人员关系不参与权限判定。兼容旧 create/update 的负责人校验接入 #253 应用用例，负责人改为原协作人时移除其协作角色并记录前后名单。

AI 审核的 createRisk/updateRisk 仓储边界同样复用资格与互斥校验，避免其它写入入口绕过新关系约束。AI 审核不修改协作名单；选择现有协作人为负责人时拒绝该次提交，须在风险人员入口统一调整，不静默移除协作人。原 AI 审核权限、事件和事务保持不变；专属真实 SQLite 测试核对该仓储边界，不冒充全链路模型验收。

页面维护独立待保存选择与期望版本；失败或冲突后回读实际名单。相同名单且版本已推进时提示已保存；其余情况显示服务端名单，明确确认后使用最新版本重试。读取失败可重新核对；不会自动使用新版本覆盖别人保存的内容。

## 并行整合

#253 负责 Risks.tsx 公共新增/描述/程度、projectRisk.ts create/update、riskAccess/riskOperations。本单仅人员挂载和 owner 兼容块。依赖来源：`1662120b65295c137b8e38c19c85444abe466ba0`、`0a7bbf97ff9e585ad91160a70a915e51eccd2c23`。

#256 提供独立图片 schema/SQL 和既有库迁移：`e3e7d077be9baad1e2e383ed4395dce0bd65618e`、`8dc8f7ec536c81ba5bda8b8b21f34df11102357a`。本单按协调约定统一整合 bootstrap manifest/generator/测试、浏览器建表夹具和发布工具登记；不包含图片业务实现。旧步骤保留，新增步骤精确 DDL 与新库/重复迁移以隔离 CI 核对。

## 验证及待办

本轮功能开发需同步按《功能开发随同架构重构-Codex执行要求》整理架构，要求持续生效。人员链路为 `projectRiskPeopleProcedures → application/project/riskPeople → db/repositories/project-risk/riskPeople`，去重、角色互斥、新增资格及历史保留规则在 `domain/project/riskPeople.ts`，应用以最小操作接口组织权限、版本、写入及审计。SQL 与原始 Drizzle 事务只由仓储持有，写入保持同步 IMMEDIATE。旧 create/update 及 AI 仓储的资格适配复用同一纯规则；owner-only 更新返回前后名单，继续由原事务统一记录事件及回滚。

共享 `riskAccessReader` 和新增/基础编辑事务由 #253 唯一迁移并整合；#254 接入人员 helper，#261 接入图片仓储。组长 260-1/259-1 的新增默认负责人缺陷由 #253 统一修复：非成员管理员仍可管理风险，但不能因其管理员身份被默认为有效风险人员。人员资格校验不放宽。风险 router 中尚未涉及的状态/列表等旧路径、全项目 `writeMemoryChange` 基础能力保持原位置，不声称全模块完成迁移。

本轮复验包含原人员 HTTP/浏览器用例、非成员管理员分配有效人员但不能分配自己、旧 owner 入口提升协作人后发生 Outbox 故障整笔回滚，以及共享新增入口的管理员/丢响应重试回归。截图关闭动画后捕获。以最新 PR 自动隔离 CI 为准，不沿用旧提交的成功结果。回退使用反向提交/PR，保留本批初始化及已经存在的人员关系数据，不通过删表回退。

HTTP 集成测试使用真实 JWT/tRPC/SQLite、合成数据，覆盖资格变化、越权、去重互斥、失效历史、旧入口、并发版本竞争、审计/Outbox/关联插入故障回滚、丢响应回读及重复 SQL。并发为同进程请求，不冒充多进程验收。

浏览器测试覆盖 1440、1024、390、375 宽度、保存刷新、第二账号、旧本地名单不自动导入、冲突保留、请求失败与服务端已提交但响应丢失。截图、console/溢出断言随 CI；尚未运行的测试不记为通过。真实 CI 结果及完整提交 SHA 在关联 PR 持续更新。

与 #257 风险删除联合验收待办：删除后所有当前视图及人员读取均须过滤无效父风险，历史关系与审计按统一删除策略保留；本单不实现风险删除。部署、既有标记库受控升级和业务验收均待另行安排，不自行合并或部署。
