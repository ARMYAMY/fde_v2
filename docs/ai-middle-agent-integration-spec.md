# AI 中台智能体接入规范

- 版本：v1.0（2026-11-19 起草）
- 适用范围：fde_v2 所有需要调用外部智能体的业务模块
- 关联规则：`docs/项目协作与质量规则.md` R8（统一入口）、R9（可观测/可降级/可对账）
- 关联文档：`docs/ai-middle-audit.md`（审计口径）、`docs/ai-service-settings.md`（AI 配置）

> 名词区分：本文规范的“智能体中台”是 **openJiuwen**（Keycloak + 网关那套，见 /ai-middle 设置页）；
> **OpenViking** 是本机记忆/上下文库（ov CLI），不是智能体运行时。二者不要混用。
> 如果未来智能体改由其他平台（含 OpenViking 侧能力）提供，只替换第 3 节的“目录同步源 + 调用适配器”，其余规范不变。

---

## 1. 一页摘要

- 业务模块**不写死智能体名称或渠道短码**，只引用**稳定的模块 key**。
- 智能体/工作流一律按**平台稳定 ID**（agentId / workflowId）绑定，名称由目录实时解析。
- 每个业务模块的绑定关系存在 `openjiuwen_configs.routes_json`，**一条记录可绑多个目标**（支持多智能体与工作流）。
- 解析顺序固定：**模块路由 → 默认智能体 → .env 兜底**；任何一级失效都降级并提示，不中断业务。
- 每次调用按 `docs/ai-middle-audit.md` 落审计：入口、触发人、单号、结果、降级原因、耗时、工具数；不落正文与密钥。
- 新增模块/智能体的动作是**加注册表一项 + 调用处一行解析 + 一条审计**，不改界面结构、不改表结构。

---

## 2. 术语

| 术语 | 含义 |
|---|---|
| moduleKey | 业务入口的稳定代码键，如 `quoteAdvice`、`contractReview`。**永不复用、永不改名**；显示名可变 |
| target | 一个绑定目标：`{ kind: "agent" \| "workflow", id }`，`id` 为平台稳定 ID |
| route | 某 moduleKey 的绑定：`{ targets: target[] }`，空数组 = 跟随默认 |
| catalog | 从平台同步的智能体/工作流目录（名称、发布状态、渠道短码），本地只读缓存 |
| default agent | 平台级默认智能体（原 `agent_shortcode`），没有单独绑定的模块全部走它 |

---

## 3. 平台接口现状（已核实，2026-11-19）

### 3.1 认证
```
POST {authBase}/realms/{realm}/protocol/openid-connect/token
grant_type=client_credentials & client_id & client_secret & scope=openid profile email
```
- token 进程内缓存，按配置哈希失效；401/403 需重新获取。
- 认证地址、Realm、Client ID、Secret、网关、工作空间为必填；Secret 只存 AES-256-GCM 密文，页面/接口不回显。

### 3.2 目录同步
```
GET {gateway}/v1/0/agent-manager/agents?workspace_id={workspaceId}
GET {gateway}/v1/0/agent-manager/agents/{agentId}/channels?workspace_id={workspaceId}
```
- 返回名称、发布状态、渠道状态/短码；缓存 10 分钟，失败回退上次成功目录并标注 stale。
- 工作流目录（已核实，2026-11-19）：
```
GET {gateway}/v1/0/agent-manager/workflows?workspace_id={workspaceId}
GET {gateway}/v1/0/agent-manager/workflows/{workflowId}/channels?workspace_id={workspaceId}
```
- 与 Agent 同构：同样需要发布**网页渠道**（WEB_PAGE）后才可绑定；status 为数字（1=启用），缓存同样转字符串。

### 3.3 调用
```
POST {gateway}/v1/0/agent-manager/agents/chat/{shortCode}?workspace_id={workspaceId}
```
- 每次调用生成 `requestId`；超时、取消、网络/鉴权/协议错误均有分类。
- 智能体返回的结构化动作必须先过**本地意图校验**，不一致则回落直连。

### 3.4 审计
- 统一走 `auditAgentCall` / `auditOpenJiuwenFallback`，字段口径见 `docs/ai-middle-audit.md`。
- 审计必带：channel（人话入口名，如 `quoteAdvice`）、shortCode（当前命中的稳定短码/目标短码）、originLabel、触发人、单号、结果、降级原因、耗时、工具数。审计表不单独存 moduleKey/target id；对账以 channel + shortCode + originLabel 为准（见 `docs/ai-middle-audit.md` 与 `db/openjiuwen-call-schema.ts`）。
- 不落完整提问/回答正文、不落密钥、不落成本字段。

---

## 4. 数据模型（routes_json）

配置表 `openjiuwen_configs` 新增**一列** `routes_json TEXT`（幂等迁移，新 `schema_migrations` id）：

```ts
/** 平台稳定标识；只存 id，不存名称 */
type AgentTargetKind = "agent" | "workflow";
type AgentTarget = { kind: AgentTargetKind; id: string };

/** 模块绑定；targets 为空数组或不填 = 跟随默认智能体 */
type ModuleRoute = { targets: AgentTarget[] };

/** 以 moduleKey 为键；未知键在读取时忽略并告警 */
type RoutesJson = Record<string, ModuleRoute>;
```

示例：

```json
{
  "quoteAdvice":    { "targets": [{ "kind": "agent", "id": "A1" }] },
  "contractReview": { "targets": [{ "kind": "agent", "id": "A1" }] },
  "weeklyReport":   { "targets": [{ "kind": "agent", "id": "A2" }, { "kind": "workflow", "id": "W1" }] }
}
```

兼容规则：
- 老字段 `agent_shortcode`（默认）与 `contract_shortcode`（合同审查）保留，作为**默认与兜底**；新路由优先。
- 初始化迁移**只新增列**（`ALTER TABLE ... ADD COLUMN routes_json`，迁移 id `20261119_openjiuwen_routes_v1`），**不回填**历史短码；老字段在运行时作为兜底解析（`resolveContractShortCode()`），数据库里 `routes_json` 为空是正常状态。
- **禁止**把名称、短码、URL 写进 routes；名称变更不需要任何数据迁移。

---

## 5. 模块注册表（代码级）

文件：`contracts/agentModules.ts`

```ts
export const AGENT_MODULES = {
  contractQuoteDefault: { label: "模块默认智能体", description: "合同报价中未单独绑定的入口使用此智能体", kinds: ["agent"] },
  quoteAdvice:    { label: "报价建议",             description: "报价详情 AI 归纳与建议",                 kinds: ["agent", "workflow"] },
  quoteDraft:     { label: "AI 起草报价",           description: "客户需求转报价草稿",                     kinds: ["agent", "workflow"] },
  quoteEstimate:  { label: "需求核对与工作量估算",   description: "新建报价时核对交付范围、待确认问题和工作量", kinds: ["agent", "workflow"] },
  quoteOptimize:  { label: "保毛利方案",             description: "解释 FDE 生成的保毛利方案",              kinds: ["agent", "workflow"] },
  quotePolish:    { label: "报价文案润色",           description: "报价标题、范围与商务文案",                 kinds: ["agent", "workflow"] },
  quoteRewrite:   { label: "AI 改价助手",           description: "按指令改价或答疑",                       kinds: ["agent", "workflow"] },
  contractReview: { label: "合同条款审查",           description: "合同条款风险审查与批注",                  kinds: ["agent", "workflow"] },
} as const;

export type ModuleKey = keyof typeof AGENT_MODULES;
```

规则：
- key 一经发布**不得改名/复用**；显示名与说明可随时改（只影响界面）。
- `kinds` 声明该模块允许绑定哪类目标，界面与校验共用；未声明 `workflow` 的模块不允许绑工作流。
- 新模块上线 = 注册表加一项 + 调用处使用 `resolveOpenJiuwenTargets(moduleKey)`，设置页自动出现该行。

---

## 6. 解析与降级

```
resolveOpenJiuwenTargets(moduleKey, options?):
  1) routes_json[moduleKey].targets（逐个校验 kind/id 在目录中存在）
  2) 模块默认（contractQuoteDefault，仅业务模块可继承）
  3) 默认智能体（agent_shortcode）
  4) .env 兜底（OPENJIUWEN_*）
```

- 目标在目录中不存在/未发布/渠道缺失 → 该 target 跳过并记 warning，继续下一级。
- 全部失效 → 调用方走既有降级（商汤/规则），并落审计 `status=fallback`。
- 单目标模块取 `targets[0]`；多目标模块按业务语义顺序执行，顺序即数组顺序。
- 同一模块的多次调用必须带同一 `requestId` 幂等语义（重复提交不重复计费/生成）。

---

## 7. 接口规范（tRPC，AI 中台设置页）

现有：
- 设置页呈现为**单表**：首行「默认智能体（全局兜底）」，其余为注册表业务入口；工作流作为下拉的另一个分组出现，**不新增区块**。
- 配置搬运：设置页支持「导出加密配置包」与「导入文件」迁移非密钥字段（authBase/realm/clientId/gateway/workspaceId/默认渠道/路由），包内 `clientSecret`/`memoryBridgeToken` 使用用户口令 AES 加密后随包转移；**Secret 明文永不出库、不回显**，口令不落库。
- `aiSettings.openjiuwenStatus` — 状态 + 非密文字段 + 最近检测
- `aiSettings.openjiuwenTest` — 用当前表单值试连（secret 可留空，回退已存密文）
- `aiSettings.openjiuwenSave` — 测试通过后保存（含乐观锁 `expectedVersion`）
- `aiSettings.openjiuwenAgents` / `openjiuwenAgentsSync` — 目录读取/强制刷新
- `aiSettings.openjiuwenBindAgent` — 旧的角色绑定（default/contract），后续由路由取代

新增（Phase 1）：
- `aiSettings.agentRoutes`（query）：返回 `[{ moduleKey, label, description, kinds, targets(含解析出的名称/状态), effective: "route"|"default" }]`
- `aiSettings.agentRouteBind`（mutation）：入参 `{ moduleKey, targets: AgentTarget[], expectedVersion }`
  - 校验：moduleKey ∈ 注册表；targets[].kind ∈ 注册表 kinds；targets[].id ∈ 目录且该目标已发布网页渠道
  - 返回最新 `agentRoutes`；乐观锁冲突返回 409 提示刷新
- 展示名解析：`name` 一律从目录按 id 查询后返回，**不得回传或存储名称**。

兼容：旧 `openjiuwenBindAgent` 保留至迁移完成；`agentRoutes` 中 default/contract 两行与旧字段双向映射。

---

## 8. 新增一个智能体/模块的 Checklist（必须逐条）

平台侧：
1. 在 openJiuwen 创建智能体（或工作流），发布**网页渠道**。
2. 在设置页点「同步 Agent 目录」，确认其 `agentId` 与渠道状态。

代码侧：
3. `contracts/agentModules.ts` 加 `moduleKey`（label/description/kinds）。
4. 业务调用处统一用 `resolveOpenJiuwenTargets("moduleKey")`，**禁止**直接读 `agent_shortcode`/`contract_shortcode`。
5. 调用落审计：moduleKey、target id、channel 人话入口名、单号、结果、降级原因、耗时、工具数。
6. 返回的结构化动作过本地意图校验；不确定就降级。
7. 名称只在界面显示时从目录解析；任何地方不得持久化名称或短码。
8. 测试：解析优先级（route/default/env）、失效降级、未知 key、乐观锁冲突各至少一例。

验收：
9. `node scripts/preflight-gate.mjs --scope ...` + 定向测试。
10. `ui-smoke` 真实客户端：设置页与受影响业务页，桌面 1440×900 + 手机 390×844，console 0、溢出 0。
11. 涉及配置表变更时迁移幂等，`schema_migrations` 新增独立 id，禁止“已记账就整体 return”影响后续版本。

---

## 9. 命名与变更管理

- 智能体在平台改名：**不动本地数据**；同步目录后界面自动显示新名称。
- 智能体被删除：路由行显示「目录中不存在」，提示重选；不静默回退到错误目标。
- 业务模块改名：只改注册表 `label`；`moduleKey` 不动。
- 新增工作流：平台创建并发布网页渠道后，同步即进入目录；在支持 `workflow` 的模块行中选择即可，数据模型无需变更。

---

## 10. 安全与隐私

- Secret 加密存库，页面与接口永不回显；`.env` 仅兜底。
- 审计只存元数据；不存正文、密钥、内部成本。
- 调用统一走 AI 并发槽位与超时；失败分类可观测。

---

## 11. 附录：接入「周报生成」示例

1. 注册表加：
   ```ts
   weeklyReport: { label: "周报生成", description: "按周汇总团队进展", kinds: ["agent", "workflow"] },
   ```
2. 调用处：
   ```ts
   const targets = await resolveOpenJiuwenTargets("weeklyReport");
   const reply = await callOpenJiuwenAgent(await resolveConfigFor(targets), prompt, { context: { moduleKey: "weeklyReport" } });
   ```
3. 设置页自动出现「周报生成」行；选择智能体或工作流后立即生效。
4. 审计中该入口显示为「周报生成」+ 所选 target。
