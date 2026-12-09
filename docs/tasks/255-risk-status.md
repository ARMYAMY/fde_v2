# #255 风险状态、应对与统计

负责人 Lxyand1。用户明确授权提前依赖第一批已提交代码；独立 worktree `worktrees/codex-lxyand1-255-risk-status-mitigation`，分支 `codex/lxyand1-255-risk-status-mitigation`。

本轮功能开发需同步按本文整理架构，要求持续生效。原文：`C:/Users/Lxyand/Downloads/功能开发随同架构重构-Codex执行要求.md`。

## 基线和分工

- 开发基线：`98f9d11f3df51fd02bb257c2b7bb6202d29b360d`。
- 与 #257 共同依赖 PR #261：`c8d601387f90f225bd7d3d96ea4d95a801e7cacc`；已核对含 #253 `dfb73c719f2ab55a45fa645ae6b3b57812dc1dcf` 与 #254 `01d69c45e883ac175cc4d6482dcedcd121627fd3`。#260 新 HEAD `f1bd6ecce1daf82f31b2c51aa215b07e6ec4c5fc` 与后一提交源码无差异。#256 会话确认无未推修复。
- 普通依赖合并提交 `e87dc58cf547c7cced048fc5d17206b6954402f2`；#260 合入后普通同步 `dev-architecture@94157ba0fde70818286f18108eda84df7865723d`，提交 `2a1f4f37211b803a97bbdcf583dad5e80f1e4ed0`。PR #261 随后以 fa1ee805ca7134880d5f4ae6415d9a21b42c78af 合入（该提交仅同步历史、无额外源码差异）；已普通同步最新 dev-architecture@b635d9eedf509df3400622679adae90109727bb5，第一批依赖均已合入。本 PR 与该目标的实际差异只剩 #255 登记链路。
- #255 先写 Risks.tsx、projectRisk.ts 状态入口及 domain/riskQueries 统计入口。后端前置 `1d9b2edb97adb004b699767f4184bc0bcaa0bb71`，UI 前置 `f3f909d8b9211f2b6a921d3b08c07ba1a8ebd239` 已交 #257 顺序消费，不同时重写。
- #257 独占删除组件、用例、riskAccess 删除拒绝、删除字段及初始化/升级文件；之后只在 riskQueries 接删除过滤，Risks/projectRisk 顺序挂载删除组件与 procedures。#255 不提前引用未存在的 schema。最终由组长整合。单向顺序为第一批 → #255 PR #265 → #257 PR #266；#255 不反向合入完整删除功能。真实项目旧隐藏退出的最终部署候选须包含 #257 删除入口，不宣称本 PR 单独完成删除验收。

## 登记链路与行为

- 兼容 `projectRisk.changeStatus` 路径、状态 open/mitigating/closed、manage 权限、note 缺省/null 保留原措施；仍使用原版本 CAS、writeMemoryChange 审计/事件/Outbox。新加有效措施关闭校验，空白拒绝；关闭后明确清空措施同样拒绝，无关字段不修复历史记录。
- schema/操作者/特性开关留 router；应用层 riskStatus 使用 riskEditingStore 最小能力；真实同步事务、SQL、版本写入继续由 riskEditingRepository 持有。状态和措施同一 UPDATE，与回执及历史同事务，失败回滚。
- 独立措施复用 updateRisk，只发送 mitigation；原 description/likelihood/人员/图片及 AI 整理历史保持。独立措施 5000 字，状态请求附带变更措施沿用 note 1000 字；同次关闭只使用已保存长措施时无需重发 note。
- 复用第一批 resolveRiskOperation/hash/原事件回执；响应丢失保留确切 operationId、原字段和版本。核对原提交时允许原请求重放回执，原请求未执行才尝试原版本，不能换成新版本静默覆盖。回执成功但之后已改动时显示当前保存值并保留草稿。
- RiskStatusMitigation 保持行内、Enter/失焦保存；不截断超限值。失败/冲突明确反馈，冲突必须读取最新版本并由用户显式保存。未知结果保留完整草稿，只允许核对原提交；明确取消才丢弃当前草稿。后台查询失败保留缓存和编辑器。两格之间转移焦点不自动保存，离开整个编辑区才自动保存，避免先填措施再选状态被拆成两次提交。
- 有效记录统计统一：open 与 mitigating 计未关闭，closed 保留且可读。为兼容旧记录，未知的非 closed 状态也保守计入未关闭、显示状态待核对；不扩大允许提交的枚举。riskQueries 为列表/概览唯一有效集合入口，riskCounts 为页面/导航/概览计数规则。正式项目忽略旧浏览器 hidden；删除过滤由 #257 在唯一仓储入口接入。关闭不改变项目状态。
- 保存刷新 list/people/project.get/getOverview/project.list，图片 onChanged 触发相同刷新。编辑时固定版本，图片/人员变更引起冲突时保留草稿。
- 精确裁减架构基线中 router 到 schema/Drizzle 的两条已消失例外；不增加例外、不调整阈值/CI/依赖。

## 验证和回退

复用 riskEditing.test.ts 的合成数据库、账号与第一批夹具，补直接接口空白拒绝/越权/回滚/独立更新/版本冲突/原回执重放及统计；risk-status.spec.ts 覆盖真实 HTTP、1440×900/390×844 行内关闭重开、措施独立更新、刷新/第二账号、超限保稿、失败/冲突和成功丢响应后存在其他写入。

本地仅静态差异检查；正式测试/构建只在 GitHub 隔离 CI。此记录不宣称通过；PR 另绑定实际 head/base/合并候选/tree 和结果。#257 删除、关联/附件生命周期及第一批合入后的组合仍需联合验收。e334390d0ea9642922882e26ffea9e55a799d056 经 #256 只读技术复核，发现的焦点提前保存 P2 已修复并补回归，复核未发现新增阻塞；不代替正式非作者批准。非作者评审待安排；未自行合并、部署或操作真实数据。

本单无新 schema。回退通过审查后的反向提交，保留风险、操作回执、审计和 AI 历史，不删除数据；与 #257 集成后的回退必须保留删除标记识别和过滤。旧表单及相邻风险管理代码只消费公共保存规则，未整体迁层；本 PR 不代表项目模块全部重构完成。
