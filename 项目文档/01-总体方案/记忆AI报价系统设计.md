# FDE 团队报价系统设计

## 1. 目标与边界

面向会同时承接多个项目的 FDE 团队，提供产品、项目/人力两种报价模式，并支持持续积累经验。本轮重点是：

1. **报价逻辑沉淀**：价目表、计价规则、折扣政策以结构化表单配置，并按版本留存。
2. **历史过程沉淀**：保存、修订、状态变更、导出以及客户反馈/成交结果都有记录，历史报价可用原价目表复现。
3. **AI 原生但价格确定**：AI 只负责理解客户需求、整理建议与检索历史证据；金额始终由确定性引擎计算，人工确认后才保存。
4. **轻量部署**：面向 1～2 人使用，记忆数据留在现有 SQLite，不新增记忆服务依赖。

不在本轮范围：CRM 商机全流程、订单/合同/回款、电子签章、客户自助下单。

## 2. 开源方案调研与取舍

调研时间：2026-11-12。参考项目与可借鉴点：

| 参考 | 可借鉴的设计 | 本轮是否采用 |
| --- | --- | --- |
| [zhuatech-cn/zhuatech-cpq](https://github.com/zhuatech-cn/zhuatech-cpq) | 规则计价、折扣红线、报价审批、版本台账 | 采用规则计价、折扣阈值与审批、版本快照 |
| [Kohronburton/supplier-pricing-engine](https://github.com/Kohronburton/supplier-pricing-engine) | 确定性计价管线、规则/价表版本化、可解释报价、逐行 provenance | 采用：引擎纯函数、无模型参与、每行带 `explanation` 与 `ruleRef` |
| [ChronoSLM/open-cpq](https://github.com/ChronoSLM/open-cpq) | 价格逻辑显性化、可检索的报价版本历史 | 采用不可变修订与历史查询 |
| [christopher-talke/SwiftCPQ](https://github.com/christopher-talke/SwiftCPQ) | 版本历史与回滚、产品目录 | 采用版本化价目表；回滚以“启用历史版本”实现 |
| [wwnetboy/quotation-system](https://github.com/wwnetboy/quotation-system) | 轻量报价单、明细、折扣、历史版本 | 采用轻量报价单模型与列表/详情交互 |
| [xxjtong/quote-system](https://github.com/xxjtong/quote-system) | 保存时点的产品快照字段 | 采用完整 `input_json` + `breakdown_json` 快照 |
| [uselotus/lotus](https://github.com/uselotus/lotus) | SaaS 订阅/用量计价的打包思路 | 未直接复用；本产品按席位/存储/项目/增值服务计价 |

共性结论：**计价引擎必须确定性；价目表与报价必须版本化；报价行必须能解释；修订不可覆盖历史；AI 不进入权威价格路径。**

## 3. 总体方案

### 3.1 数据模型

| 表 | 作用 | 关键字段 |
| --- | --- | --- |
| `quote_price_books` | 价目表版本 | `name`、`version`、`status`（draft/active/retired）、`rules_json`、`content_hash` |
| `quotes` | 报价主记录 | `quote_no`、客户、负责人、`status`、`current_revision_no`、`total_cents` |
| `quote_revisions` | 不可变修订快照 | `revision_no`、`price_book_id/version/hash`、`input_json`、`breakdown_json`、金额、`content_hash`、`change_note` |
| `quote_events` | 过程台账 | `event_type`、`summary`、`metadata_json`、`actor_user_id`、时间 |
| `quote_memory_notes` | 报价经验与结果 | `quote_id`、`revision_no`、`kind`（feedback/outcome）、`content`、创建人与时间 |

金额统一以「分」存储，避免浮点误差；展示层再格式化为元。

### 3.2 两种报价模式

- **产品报价**：版本基础包 + 超出席位/存储/项目 + 增值服务 + 多年期与阶梯折扣。
- **项目 / 人力报价**：按阶段录入人力角色与人天，乘以人天单价，加入费用项、项目管理费和风险预备金，再统一折扣与税。

两种模式共用同一套价目表版本、修订快照、审批、导出与经验记忆；报价 `mode` 写入修订快照，历史数据没有 `mode` 时按产品报价兼容。

### 3.3 项目与人力计价规则

- 价目表 `laborRoles`：角色、对人天单价、可选内部成本单价。
- 价目表 `expenses`：差旅、硬件、第三方服务等，支持一次性/按天/按单位。
- 价目表 `projectSettings`：项目管理费%、风险预备金%、毛利底线%。
- 计算顺序：人力小计 → 费用项 → 管理费 → 预备金 → 人工折扣 → 税。
- 内部成本与毛利只写入快照并在详情页展示，不进入对客报价单与打印内容。
- 毛利低于底线或部分角色未配置成本时给出警告；超阈值折扣仍需审批。

### 3.4 价目表规则

`rules_json` 由契约校验（`contracts/quote.ts`）：

- `editions`：版本、基础年费、包含席位/存储/项目、超出单价。
- `addons`：一次性、按月、按年、按天四类增值服务。
- `terms`：可选订阅期及多年期折扣。
- `volumeTiers`：按席位的阶梯折扣。
- `discountPolicy`：人工折扣上限与审批阈值。
- `tax`：税率。

价目表**只增不改**：保存生成新版本草稿，管理员启用后作用于新报价；历史修订仍绑定原版本。

### 3.5 产品计价顺序

1. 版本基础包（按合同月数折算）
2. 超出席位 / 存储 / 项目
3. 增值服务（按一次性/月/年/天计）
4. 多年期折扣（仅订阅类费用）
5. 席位阶梯折扣（仅订阅类费用）
6. 人工折扣（对折后金额，超过阈值标记需审批）
7. 税（含税价仅说明税额，未税价另加增值税）

每行输出数量、单价、金额、解释与规则来源，前端与打印报价单都直接使用该结果。

### 3.6 复现与审计

- 修订保存 `input_json`（含默认值归一化、增值服务按 key 排序）、`breakdown_json`、价目表版本与内容哈希、计价引擎版本。
- `content_hash = sha256(pricingVersion + priceBookHash + normalizedConfig)`。
- 同一输入 + 同一价目表版本必须得到完全相同的金额（单元测试覆盖）。
- `quote_events` 记录创建、修订（前后版本与金额差）、状态变更（含审批人）、导出，并同步写 `audit_logs`。

### 3.7 状态与审批

`draft → pending_approval → sent → accepted / rejected / expired → archived`，非法流转由服务端拒绝。

当人工折扣超过 `approvalThresholdPercent`：

- 不能从 `draft` 直接发送；
- 必须进入 `pending_approval`；
- 只有管理员可以把 `pending_approval → sent`（记录为审批通过）。

### 3.8 AI 辅助流程

1. 用户选择产品/项目模式并粘贴客户需求（最多 8000 字）。后端只提供当前价目表的公开摘要：产品模式给版本、额度与增值服务；项目模式给角色名称、费用项与项目参数，不发送内部成本单价。
2. 模型输出经过严格 schema 校验：版本/角色/增值服务/费用项 key 必须存在；席位/人天/数量在上限内；每条依据必须是需求原文的逐字片段。项目建议按阶段返回人力行与人天。
3. 用户在界面逐项核对建议、缺失信息和证据，勾选“已核对”后才能应用到表单。
4. 应用后仍走原有试算与保存流程；模型不产出金额，不直接创建报价。
5. AI 未配置时返回明确提示，用户可继续手动报价。

### 3.9 经验记忆与检索

- 报价详情页可记录「客户反馈」或「成交结果」，并关联当前修订版本。
- 记忆按报价负责人/管理员隔离，不向无权用户或模型泄露。
- 检索使用参数化 SQL `LIKE`（转义通配符、限制长度与条数），结果展示客户、报价号、版本、记录人、时间与原文。
- 记忆先作为人工参考；后续可在此基础上增加“采纳建议”的结构化反馈，而不改变权威计价路径。

### 3.10 权限

- 价目表保存/启用：管理员。
- 报价创建、查看：已登录且状态正常的成员。
- 修订与状态变更：报价负责人或管理员。

## 4. 接口与页面

- `quote.catalogs.list/active/save/activate`：价目表版本管理（首次访问自动建立默认价目表）。
- `quote.preview`：试算（不落库，返回与保存一致的结果与指纹）。
- `quote.create`：创建报价与 v0 快照。
- `quote.revise`：生成不可变的新修订，默认使用当前生效价目表。
- `quote.changeStatus`：状态流转与审批。
- `quote.recordExport`：导出留痕（可指定实际打印的修订版本，仅负责人/管理员）。
- `quote.draftWithAi`：AI 需求整理，返回待确认建议与证据，不写库。
- `quoteMemory.add/search`：保存与检索报价反馈/成交结果。
- `quote.list/get`：列表与详情（含修订、事件）。

页面与上手引导：

- 首次进入出现三步引导卡（说清楚要报什么 → 核对价格怎么来的 → 保存并推进），可关闭，并在页面保留「使用指引」入口。
- 新建报价改为三步向导：基本信息（选产品/项目模式、客户与标题）→ 需求与配置（可贴需求让 AI 整理）→ 核对保存；右侧始终显示逐行试算。
- 列表空状态提供「新建第一份报价」和「先看指引」；AI 输入框提供示例需求。
- 详情页按报价状态显示「下一步」提示（发送、审批、记录反馈、成交沉淀等）。

- `/quotes`：报价列表、产品/项目模式切换、实时试算新建、AI 需求整理、结构化价目表编辑器（版本列表/启用、人力与费用规则）。
- `/quotes/:quoteId`：报价单、修订切换、按阶段的人力与费用明细、内部毛利测算、历史过程、经验记忆、打印/导出。

## 5. 落地与迁移

新增表可通过以下任一方式建立：

```bash
npm run db:migrate-quotes        # 幂等 SQL 迁移（推荐）
# 或
npm run db:push                  # drizzle 按 schema 同步
```

首次打开报价页面时，系统会自动创建并启用「记忆AI 标准价目表 v1」，无需手工种子数据。实际价格由管理员在「价目表」中修改并保存新版本后启用。迁移同时包含 `quote_memory_notes`，可重复执行；先在数据库副本验证，不自动切换生产服务。已有价目表若尚无人力/费用规则，需管理员在「价目表」中补充并保存新版本后启用，项目报价才可使用。

## 6. 验证

- `contracts/quote.test.ts`：产品计费、项目阶段/人力/费用/管理费/预备金、毛利、折扣、税、非法输入、确定性。
- `api/services/quoteService.test.ts`：价目表版本化、产品与项目报价、修订快照不可变、换价后旧报价复现、审批流转、权限、导出留痕、修订后重新审批、草稿价目表拒绝。
- `api/services/quoteDraftService.test.ts`：AI 建议的 key/上限校验、逐字证据校验、越界与空输入。
- `api/routers/quoteMemory.test.ts`：记忆写入、版本关联、权限隔离、LIKE 转义与分页。
- 全量 `vitest run` 与生产构建通过；浏览器冒烟验证列表、AI 面板、结构化价目表与详情页记忆面板。真实模型与会话检索需在配置模型后另行验证。

## 7. 后续可扩展

- 报价模板与条款库；
- 导出 Excel/PDF 服务端渲染（当前使用浏览器打印）；
- 报价与项目/商机关联、成交后转合同；
- 折扣审批的多级流程与授权矩阵；
- 经验检索升级：数据量增大后再考虑 FTS5 或向量检索；
- 报价与项目/商机关联后自动带入阶段和负责人，形成“项目 → 报价 → 交付”的闭环；
- 价格建议：基于历史成交记录提示参考区间，模型只做建议，不进入权威计价路径；
- 导出 Excel/PDF 服务端渲染与条款模板。

## 8. Agent 接入（Claude Code / Codex）

### 8.1 架构与边界

采用「公共 IT 系统做确定性底座 + 本地强推理 Agent 做需求理解」的双端协同：

- **本地 Agent**（Claude Code / Codex / 自建脚本）：读取客户 PDF、会议纪要、源码与架构图，拆解交付范围与风险；不保存任何价格逻辑。
- **报价系统（SSOT）**：维护唯一生效的价目表、混合税率、毛利红线、团队记忆与报价修订快照；所有金额在服务端确定性计算。
- **权限边界**：Agent 以个人 PAT 鉴权，只能读取对外价目表、试算、创建 `DRAFT` 草稿和读写团队记忆；不能导出正式报价，也不能绕过 `BELOW_FLOOR` 的人工放行。

### 8.2 鉴权

- 成员在「报价 → Agent 接入」创建个人访问令牌（`fde_pat_…`），明文只展示一次，服务端仅保存 SHA-256 哈希。
- 令牌可随时撤销；每次调用更新 `last_used_at`。令牌绑定账号，Agent 创建的草稿自动归属该成员。
- 数据表 `quote_agent_tokens`，迁移：`pnpm tsx db/migrate-quote-agent.ts`（或 `npm run db:migrate-quote-agent`）。服务首次使用时也会幂等建表。

### 8.3 MCP 与 REST 接口

MCP Streamable HTTP 端点：`POST /api/mcp/rpc`（JSON-RPC 2.0，支持 `initialize`、`tools/list`、`tools/call`）。同一能力同时暴露 REST，便于脚本调用。

| MCP Tool | REST | 输入 | 返回与约束 |
| :--- | :--- | :--- | :--- |
| `list_quote_baselines` | `GET /api/mcp/baselines` | `category?` | 生效价目表的角色对外单价、服务/硬件税率、人月天数、毛利红线、自进化校准系数与 PERT 工作块；**不含内部人天成本**。 |
| `simulate_quote_margin` | `POST /api/mcp/simulate` | `items[]`, `discount_pct`, `budget_total?` | 混合税率含税总价与税额拆分，`margin_status` 恒为 `REVIEW_REQUIRED` 并附 `requires_web_margin_review`；不落库、不返回任何成本或毛利结论，实际毛利校验回 Web 端。 |
| `create_quote_draft` | `POST /api/mcp/quotes/draft` | `meta`, `items[]`, `discount_pct?`, `risk_notes[]` | 创建 `DRAFT` 报价，返回 `quote_id`、`quote_no`、`preview_url`；风险提示写入修订说明。 |
| `get_quote_diff` | `GET /api/mcp/quotes/:id/diff?base_ver=&target_ver=` | 报价与两个版本号 | 含税总价差额与逐行 `新增/删除/调整/未变`，供 Agent 撰写调价说明。 |
| `search_quote_memory` | `GET /api/mcp/memory` | `query?`, `customer?`, `quote_id?`, `kind?` | 检索全团队共享的客户反馈与成交结果。 |
| `add_quote_memory` | `POST /api/mcp/memory` | `quote_id`, `kind`, `content` | 写入团队记忆，记录创建人。 |

客户端接入示例（以实际部署域名替换）：

```bash
# Claude Code
claude mcp add --transport http fde-quote https://<host>/api/mcp/rpc \
  --header "Authorization: Bearer <PAT>"

# Codex（~/.codex/config.toml）
[mcp_servers.fde-quote]
url = "https://<host>/api/mcp/rpc"
bearer_token_env_var = "FDE_QUOTE_TOKEN"
```

### 8.4 成本脱敏与审批门禁

- 基线接口只返回对外单价；试算接口只做公开金额计算，不读取内部成本，也不返回毛利结论，防止通过反复试探反推成本。
- Agent 只能创建草稿；正式 PDF 导出、状态推进与低于红线的报价仍需在 Web 端由负责人/管理员操作。
- 令牌明文不落库、不写日志；撤销即失效。

### 8.5 验证

- `api/routes/mcp.test.ts`：缺令牌/撤销令牌 401、基线不含成本、试算金额（`REVIEW_REQUIRED` 且不同内部成本下响应一致）、草稿归属与预览链接、版本 Diff、共享记忆、MCP 初始化/工具列表/工具调用。

## 9. 团队共享与权限（2026-11-15 调整）

面向商务销售与 FDE 共同使用：

- **共享数据**：报价列表与详情对所有已登录成员可见；价目表页对所有成员开放，非管理员为只读。
- **共享记忆**：`quote_memory_notes` 取消按负责人隔离，所有成员可检索、可补充；删除仅限记录作者或管理员，前端按作者显示删除入口。
- **AI 起草**：`gatherDraftMemory` 使用全团队记忆池，以客户名过滤，作为语气与常见遗漏参考，不作为本次需求证据。
- **写入边界**：报价修订与状态推进仍限报价负责人或管理员；Agent 草稿归令牌所属成员。

## 10. 本轮界面迭代（对齐 fde.html 原型）

- **价目表独立成页** `/quotes/price-book`：角色对外单价、内部成本、标准毛利率一表呈现；税费、人月折算、毛利红线与折扣政策同页维护；非管理员只读。
- **报价明细密集表**：名称/交付说明/角色/税目/工作量行内直接编辑；新增「对外未税」行级一口价（`priceOverride`），覆盖后仍保留内部成本与行毛利；“恢复按价目表”一键还原；支持按类别分组小计。
- **吸顶 KPI 监控**：含税总价、内部成本、毛利额、综合毛利率与红线刻度在滚动改单时始终可见。
- **行级毛利**：每行显示毛利率与内部成本，低于红线标红；未配置成本的角色显示「成本待补全」。

## 11. 2026-11-15 第二轮全面审查与加固

本轮以“全能专家审查 + 反复迭代”为目标，对功能正确性、安全、稳定性、易用性、AI 原生与自进化做了横切复核，发现并修复以下实质问题（每项均有测试或浏览器走查证据）：

**计价与数据可信**
- 服务端从绑定价目表生成权威 `mixedConfig` 快照（税率/人月折算/毛利红线），拒绝客户端伪造（api/services/quoteService.ts `bindQuoteConfigToPriceBook`）。
- 行级一口价（`priceOverride`）优惠并入折扣上限与审批阈值，堵住“用一口价绕过折扣政策”的漏洞。
- 客户导出与打印统一走 `clientQuoteLines` 字段白名单投影：不输出采购金额/内部说明；混合模式含税毛利改按未税收入计算。
- 未知成本不再伪装成 100% 毛利：`projectSummary.missingCostRates` / `flags.costUnknown`，`marginCents/marginPercent/belowMarginFloor` 可空，详情、内部 CSV、KPI 条显示“待补全”。
- 金额十进制化（`contracts/money.ts` BigInt 半分舍入、安全整数累加），小数工作量/折扣不再丢分；极值输入直接拒绝且不落库。
- 估期阶段人天按 0.1 天余数分配守恒，阶段和严格等于总量。

**权限与稳定性**
- 审批按“具体修订版本”执行：超折扣/低毛利 `draft → pending_approval`，管理员批准后方可 `sent` 与导出；导出前强制留痕+校验，未知成本版本禁止批准导出；新修订使旧批准失效（`quote_revision_approvals` 按内容哈希绑定）。
- `create/revise/duplicate` 支持 `requestId` 幂等与 `expectedRevisionNo` 乐观锁，并发修订返回 `CONFLICT` 并保留编辑，重试不会重复建单。
- 复盘样本与校准改为管理员维护；样本绑定报价版本与估算快照，只有确认过的独立项目参与学习；重复提交去重；“已校准准确”的版本不会被旧样本拉偏。
- 列表分页改 `(sort value, id)` keyset 游标，修复按金额/更新时间排序翻页漏单；LIKE 搜索按 `%/_` 字面转义。
- PAT 绑定签发时凭证版本：改密/禁用/重启用后旧令牌失效；Agent 试算不读取成本、统一 `REVIEW_REQUIRED`，防二分探测。
- 文档解析复用隔离子进程：稀疏 XLSX 声明范围上限、实际单元格计数、并发 2、超时 60 秒、取消即终止并清理临时文件（修复 8KB 文件阻塞整个 API 的缺陷）。

**AI 原生与易用性**
- 工作台保存当前标签页草稿（需求材料+明细+人工修改），刷新/返回可恢复，保存成功自动清除；按账号隔离、限尺寸限时长、损坏静默忽略。
- 估算进行中可一键取消（真实中止传输，释放并发名额），迟到结果不覆盖后续手工编辑；失败材料可原地重试，不再用“缺一份”的材料硬算。
- Copilot 高影响动作（折扣/税目/一口价/增删行）先展示确定性前后差异与含税总价，一次确认后应用并可撤销；请求过期/卸载不落结果；改用 Radix Dialog 补齐焦点管理与可访问名。
- 文案改写校验数字与付款节点集合不变，改动即拒绝并保留原文。
- AI 估算返回 `calibration`（状态/依据/前后人天）与 `memoryReferences`（来源报价链接），主界面展示“为什么是这个数”；硬件金额证据去重，否定/排除采购不落金额。
- LLM 调用链贯通 `AbortSignal` 与整次操作预算，取消不重试、及时释放名额。

**验证方式**
- 全量回归 636 项通过（含新增 171 项针对上述修复）；报价相关 ESLint 零问题；`tsc -b` 报价相关零错误（仅剩客户/项目等页面的既有历史错误）。
- 真实浏览器黑盒走查（隔离 SQLite + 本地合成 LLM Provider + 真实构建前端）：12/12 场景通过——AI 估算→行内编辑→KPI 重算→刷新恢复→Copilot 折扣确认→保存→修订触发审批门禁→销售只读边界→团队记忆→移动端 390px 无横向溢出；审批门禁经数据库与 API 复核（v1 15% 折扣 `requiresApproval:true, canExport:false`，管理员批准后 `approved:true`）。
