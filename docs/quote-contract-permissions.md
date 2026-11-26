# 报价 / 合同权限口径（2026-11-19）

## 框架与实现位置

- 复用仓库已有的 `@casl/ability`（`api/services/projectPolicy.ts` 已在用），不引入外部 PDP。
- 对象级判断：`api/services/quoteAccessPolicy.ts`
- 列表 SQL 范围：`api/repositories/accessScope.ts`（与项目模块 `projectScope` 同口径）
- DB 装配：`api/services/quoteAccess.ts`
- 指定审批人：`api/services/permissionGrants.ts` + `user_permissions` 表

## 规则

| 动作 | 管理员 | 报价负责人 | 项目可读者（按 projectPolicy） | 指定审批人 |
|---|---|---|---|---|
| 报价详情 / 列表 / AI 审查 | ✅ | ✅ | ✅ | ✅（授权含全局读） |
| 报价修改 / 修订 / 删除 / 导出 | ✅ | ✅ | ❌ | ❌ |
| 批准报价 `pending_approval → approved`（再由 `approved → sent`） | ✅（受按单指派约束，见下） | ❌ | ❌ | ✅ `quote:approve`（受按单指派约束） |
| 合同详情 / 列表 / 下载 | ✅ | ✅ | ✅（继承报价） | ✅（授权含全局读） |
| 合同改稿 | ✅ | ✅ | ❌ | ❌ |
| 合同定稿 / 签署 | ✅ | ✅ | ❌ | ✅ `contract:finalize` |
| 合同 AI 审查 | ✅ | ✅ | ✅ | ✅（代拟改法仍需可编辑） |
| 客户确认单下载 / 邮件 / 飞书推送 | ✅ | ✅（需 canExport） | ❌ | ❌ |

- **客户确认单与报价导出同口径（2026-11-23 定稿）**：当前修订未通过审批（`pending_approval`、折扣/毛利触发审批未批准、成本未知）时，三条对客通道一律返回 412，管理员也不能跳过；已删除（回收站）报价同样禁止外发。读取确认单内容不受影响（便于回看）。
- **内部测算字段可见性（2026-11-23 定稿）**：`quote.get` 返回的 `projectSummary`（内部成本、真实毛利、红线命中）仅对报价负责人、管理员、持 `quote:approve` / `contract:finalize` 授权者可见；其余可读用户该字段置空，对客金额（`totals`/`lines`）不受影响。

- 合同模板与公司抬头（含收款账户）、报价复盘样本与校准：仅管理员可读。
- 项目规则：`internal` 全员可读；`restricted` 需有效成员；`confidential` 需项目 owner 或 `canViewConfidential=1`。
- 未挂项目的报价：视同 `internal`，登录用户可读；修改 / 删除 / 导出仍仅限负责人与管理员。
- 读不可用统一返回 `NOT_FOUND`（防探测）；可读但不可操作返回 `FORBIDDEN`。
- 任一审批授权（`quote:approve` / `contract:finalize`）都附带域内全局读权，否则审批人无法读取待审单据。

## 审批策略与按单指派

- 审批策略：管理员可在报价审批设置中配置金额阈值与默认审批人；提交审批时 `api/services/quoteApprovalWorkflow.ts` 会排除报价负责人与提交人，并把审批任务写入 `quote_approval_assignments`。
- 存在有效指派时，只有被指派人（且仍具备 `quote:approve` 能力）能批准；非指派的管理员也会被挡住。指派对象失效（被禁用/撤销授权）时才回退到具备 `quote:approve` 的管理员/授权人。
- 状态流转是两段式：`pending_approval → approved`（审批动作）→ `approved → sent`（发送动作）；不存在 `pending_approval → sent` 的一步合并。
- 待审批状态不能“直接拒绝”；退回请使用 `→ draft` 并填写说明。

## 运维操作

- 管理员在「用户管理 → 业务授权」为用户勾选「批报价」「定稿合同」，实际写入 `user_permissions`。
- 撤销授权立即生效，无需重新登录。
- 要让某单报价真正受限，应把其关联项目设为 `restricted` / `confidential`；`internal` 项目按设计对全员可见。

## 已知后续项（本次未做）

- KB 团队历史 chunk 级过滤：`draft` / 无单据 id 的检索仍可能带出受限报价的脱敏历史文本。
- 价目表 `costDailyRate` 对非管理员的展示：前端报价计算依赖成本，需产品决策后单独处理。
