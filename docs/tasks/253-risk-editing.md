# #253 风险基础编辑

基线：`9a0b97b0aa7930b46e4e7601047a88be024dafaa`，分支 `codex/lxyand1-253-risk-edit`。

create/update 保留原接口，新增可选 operationId；旧客户端以版本化请求指纹兼容重试。应用层在 IMMEDIATE 事务内复核账号、项目权限、风险负责人权限、版本，再写风险、审计、项目事件及 Outbox。操作回执使用项目事件唯一键和指纹，同键异内容拒绝；授权先于回执读取，重试返回当前记录，不还原后续修改、不重复创建。后续事件清理必须保留这些业务回执。

描述与程度编辑固定开始编辑时的版本。失败保留草稿；冲突必须明确重新核对服务端值后才能再次保存。未知结果保留原 operationId 和请求，允许原提交重试。字数校验共享 contracts/riskEditing.ts，输入不截断，空白和超限都有反馈。新增使用 createBusinessId 兼容旧客户端。页面关闭后的未保存草稿不保证恢复；重新进入先核对服务端结果。

权限按 #162 的风险负责人/项目管理者编辑职责执行，不新增角色。riskAccess.ts 是 #254/#256 共用事务权限入口；图片/人员操作仍各自执行对应管理规则。#253 不引入新表、初始化步骤或依赖。#254 负责人员表和共享初始化整合，#256 负责图片专属 schema/SQL，经协调追加，不覆盖已有步骤。

公共入口分工：#253 维护 Risks.tsx 新增/描述/程度和 projectRisk.ts create/update；#254 只维护成员组件与人员 procedure 挂载，及 riskOperations 的 owner 兼容块；#256 维护图片组件与独立附件路由。其他会话的实现在其 PR 合入后再同步联合验收，不当作本单已实现。

验证：专属后端测试检查回执、权限、冲突和事务回滚；浏览器检查 1440/390 宽度，新增/更新丢响应重试、空白/超限保稿、冲突核对、程度保存和第二账号读取。正式结果以当前 PR CI 记录为准，编写测试不表示通过。未合并、未部署，未操作真实数据。

## 2026-12-09 评审修复与分层

259-1：未入组管理员有管理权，但不能作为项目风险负责人。页面按当前成员、项目负责人的顺序选默认人，两者均不在成员名单则保持未分配；不修改服务端成员资格校验。未知结果仍冻结原请求，包括负责人、版本和 operationId，不能刷新后生成另一份新增。

本阶段持续遵循组员提供的《功能开发随同架构重构-Codex执行要求.md》。原 projectRisk create/update 及页面入口兼容；RiskAccessReader 从同一事务读取当前账号、范围内项目、成员和风险。riskAccess 应用复用 domain/project/access 的权限规则；riskOperations 通过 RiskEditingStore 编排。SQL、CAS、真实 IMMEDIATE 事务和 writeMemoryChange 适配归 db/repositories/project-risk，应用不持有原始 Drizzle 事务。编号及默认人纯计算归 domain/project/riskEditing，SHA-256 回执键归 api/core/project/riskOperationKey；哈希输入顺序、原错误码/文案、返回值、审计/事件/Outbox 原子性保持。

架构配置仅增加项目仓储 project/、project-risk/ 及技术层 api/core/project/ 的模块归属，同步规则摘要，保留全部逐项例外及门槛。覆盖 include 原已包含 api、domain、db/repositories，本单不改覆盖范围。

#253 统一共享 reader 和新增修复；#254 在人员仓储接入 owner 校验与人员变更原子接口，#256 在图片仓储绑定相同 reader。顺序 #259 → #260 → #261；各自 CI 不替代最终组合的文字、人员、图片互不覆盖及权限变化联验。相邻 list/changeStatus、AI 接纳与旧 projectMemoryAccess 共享实现本单不迁移，后续分单处理；原 ProjectMemoryInsights 调用保持兼容。

新增后端非成员管理员/非法负责人及更新事件故障回滚；新增 1024/375 浏览器实际管理员操作、响应丢失原请求重试、刷新/第二账号一致及截图。原 1440/390 流程保留。正式验证仅在隔离 CI，结果绑定 PR 最新 head/base/候选；此次修复无 schema、初始化、依赖或部署变化，可反向提交恢复源码，业务回执不清理。
