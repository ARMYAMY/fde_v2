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
| 批准报价 `pending_approval → sent` | ✅ | ❌ | ❌ | ✅ `quote:approve` |
| 合同详情 / 列表 / 下载 | ✅ | ✅ | ✅（继承报价） | ✅（授权含全局读） |
| 合同改稿 | ✅ | ✅ | ❌ | ❌ |
| 合同定稿 / 签署 | ✅ | ✅ | ❌ | ✅ `contract:finalize` |
| 合同 AI 审查 | ✅ | ✅ | ✅ | ✅（代拟改法仍需可编辑） |

- 合同模板与公司抬头（含收款账户）、报价复盘样本与校准：仅管理员可读。
- 项目规则：`internal` 全员可读；`restricted` 需有效成员；`confidential` 需项目 owner 或 `canViewConfidential=1`。
- 未挂项目的报价：视同 `internal`，登录用户可读；修改 / 删除 / 导出仍仅限负责人与管理员。
- 读不可用统一返回 `NOT_FOUND`（防探测）；可读但不可操作返回 `FORBIDDEN`。
- 任一审批授权（`quote:approve` / `contract:finalize`）都附带域内全局读权，否则审批人无法读取待审单据。

## 运维操作

- 管理员在「用户管理 → 业务授权」为用户勾选「批报价」「定稿合同」，实际写入 `user_permissions`。
- 撤销授权立即生效，无需重新登录。
- 要让某单报价真正受限，应把其关联项目设为 `restricted` / `confidential`；`internal` 项目按设计对全员可见。

## 已知后续项（本次未做）

- KB 团队历史 chunk 级过滤：`draft` / 无单据 id 的检索仍可能带出受限报价的脱敏历史文本。
- 价目表 `costDailyRate` 对非管理员的展示：前端报价计算依赖成本，需产品决策后单独处理。
