# 本地 dev 启用 openjiuwen KB 开关 + 三层线上验证报告

- 验证日期：2026-11-18（本地，Windows 主机）
- 分支：`feat/openjiuwen-kb-planA`
  - 层①②：`24991de`（自建知识库写入沉淀 + 读取召回）
  - 层③：`7eb5b35`（AI 动作层：起草 / 审查 / 试算）
  - 基线：`4bb5917`（`dev/merge-20261116` tip，半合并态）
- 工作区：`D:/agent/fde_v2/worktrees/openjiuwen-kb`（独立 worktree + 独立 node_modules，未改动 `code` 工作区任何文件）
- 证据目录：`D:/agent/fde_v2/openjiuwen-kb-planA-20261118/evidence/local-dev-verify/`
- 结论：**三层 AI 能力在真实系统里端到端可用**（层①回填成功、层②召回+问答成功、层③三个动作全部在真实浏览器触发并返回 200），console 错误 0；KB 专项测试 35/35，`pnpm build` EXIT=0。
- 生产环境未触碰（远程 `218.23.116.223` / `fde-v2.service` 全程未操作），开关只在本地 `.env` 与本地 dev 进程内开启。

---

## 1. 验证基线（合并态如何搭起来的）

### 1.1 分支与提交在位

```
git -C worktrees/openjiuwen-kb log --oneline -3
7eb5b35 feat(openjiuwen-kb): 层③ AI 动作层（起草/审查/试算，建议不落库）
24991de feat(openjiuwen-kb): 自建知识库写入沉淀 + 读取召回（形态 A）
4bb5917 fix(contract): 报价软删后合同/确认单不再 404（allowDeleted 白名单）
merge-base(dev/merge-20261116, feat/openjiuwen-kb-planA) = 4bb5917   # 与 dev/merge-20261116 tip 一致
```

### 1.2 为什么必须搭「合并态」而不是分支裸跑

`code` 工作区当前是半合并状态：`dev/merge-20261116` tip `4bb5917` 之上还有 **164 个在途改动文件（含 48 个未跟踪文件）** 属于其他 lane。分支单独跑会缺这些符号：

- `api/routers/aiSettings.ts` 引用 `listModelsInputSchema`，而分支里 `contracts/aiService.ts` 尚未导出该符号 → API 进程不是报错，而是 **tRPC 路由装载阶段就抛** `Cannot use 'in' operator to search for '~standard' in undefined`；
- 基线 `quoteContractService.ts` / `quoteExport.ts` 等缺符号（层③ 交付报告 §7 已记录）。

**合并态构建（本次采用，可复现）**：

```bash
cd D:/agent/fde_v2/worktrees/openjiuwen-kb
git checkout HEAD -- .                     # 回到分支 HEAD（7eb5b35）
# 把 code 工作区当前在途改动（含未跟踪文件，排除 .env / *.db / tmp）覆盖进来
python <逐文件复制脚本>                    # 本次复制 164 个文件，跳过 4 个（.env 等）
python D:/agent/fde_v2/work/ojkb-hunks.py       # 把层①②的 7 个小改动打回（boot/router/env/aiProvider/页面挂载）
python D:/agent/fde_v2/work/ojkb-hunks-l3.py    # 把层③的面板挂载打回（QuoteDetail / QuoteBuilder）
```

> 说明：合并态只是**验证用的临时工作区状态**。本次验证结束后已执行 `git checkout HEAD -- .` 并把从 `code` 复制来的未跟踪文件清掉，worktree 回到干净的分支 HEAD 状态（只保留 gitignored 的 `.env`、本地 DB 副本与 `tmp/` 验证脚本）。仓库里只多了本次提交的证据目录。

### 1.3 本次踩到的合并态陷阱（重要，已修复）

> 首次尝试直接 `git stash apply stash@{0}`（上一轮留下的 `l3-verify-snapshot`）**是不够的**，会同时引入三个跨层缺陷，全部属于「合并态搭错」，不是层①/②/③ 的功能缺陷：

| 现象 | 根因 | 证据 |
|---|---|---|
| `openjiuwenKb.status` 返回 `enabled: null`、面板全不出 | stash 快照里的 `api/lib/env.ts` 是 `code` 工作区版本，**覆盖掉了分支的 `featureOpenjiuwenKb` / `featureOpenjiuwenKbSync`** | stash 内 `env.ts` 中 `featureOpenjiuwenKb` 计数为 0；分支 HEAD 为 2 |
| 报价详情页动态加载 500 | 未跟踪目录 `src/lib/xlsx/` 未被 stash 收录，`quoteExportFiles.ts` 引用 `@/lib/xlsx/workbook` 解析失败 | vite 日志 `Failed to resolve import "@/lib/xlsx/workbook"` |
| 合同页渲染崩溃 `reading 'deliveryAcceptance'` | stash 快照的 `src/pages/QuoteContract.tsx` 是**旧 content 结构版**（`content.template[field.key]`），而数据已是新结构（`content.clauses[...]`） | 合同 1/2 为 `{background,template}`，合同 6~12 为 `{background,clauses,meta,acceptance}`；`code` 当前版页面用 `content?.clauses[key]` |

改用「code 工作区当前状态 + hunk 脚本」重建后，三者全部消失。→ **合并顺序仍按层③ 报告 §7 的建议：先收 `code` 工作区在途变更，再并本分支；验证也要以 code 当前状态为基线。**

---

## 2. 开关开启方式（仅本地）

代码侧读取点：`api/lib/env.ts`

```ts
featureOpenjiuwenKb:     resolveFeatureFlag(process.env.FEATURE_OPENJIUWEN_KB,      NODE_ENV === "production")  // 读取召回 + 问答 + AI 动作入口
featureOpenjiuwenKbSync: resolveFeatureFlag(process.env.FEATURE_OPENJIUWEN_KB_SYNC, NODE_ENV === "production")  // 写入沉淀 worker
```

本地 `.env`（**已被 gitignore，未提交，也未在任何报告/日志中记录值**）：

```
FEATURE_OPENJIUWEN_KB=true
FEATURE_OPENJIUWEN_KB_SYNC=true
```

进程启动：

```bash
cd D:/agent/fde_v2/worktrees/openjiuwen-kb
DEV_PORT=3100 FEATURE_OPENJIUWEN_KB=true FEATURE_OPENJIUWEN_KB_SYNC=true \
  npx vite --port 3100 --strictPort        # 日志：evidence/local-dev-verify/dev-server.log
```

- 端口取 3100：避开 `code` 工作区已在跑的 3000（宿主 `PORT` 环境变量属 Ekko Studio，dev-watch 会拒绝被 `PORT` 影响，故这里直接起 vite 指定端口）。
- 数据库：本地库副本 `worktrees/openjiuwen-kb/fde_training.db`（从 `code/fde_training.db` 复制，**未写生产库**）。为能在浏览器登录，仅在本副本内重置了本地账号 `devlocal` 的密码哈希（不影响 `code` 工作区 DB）。
- **dev 模式 worker 不自动跑**：`api/boot.ts` 里 `startOpenjiuwenKbWorker()` 位于 `if (env.isProduction)` 块内，本地 dev 进程不会自动轮询。因此首轮回填走管理员入口 `openjiuwenKb.syncNow`（见 §3）。这是一个待决策项（见 §7.3）。

开关生效确认（真实 API）：

```json
{ "enabled": true, "syncEnabled": true, "aiState": "configured",
  "docs": 6, "chunks": 7, "syncedJobs": 6, "failedJobs": 0 }
```

---

## 3. 层① 写入沉淀：首轮回填结果

触发方式（管理员用户 `devlocal`，真实 tRPC 调用，非 mock）：

```
POST /api/trpc/openjiuwenKb.syncNow   {"batch": 50}
→ {"discovered":6,"processed":6,"synced":6,"skipped":0,"failed":0,"errors":[]}   耗时 1.4s
```

| 指标 | 结果 |
|---|---|
| 发现（关键状态单据） | **6** |
| 同步成功 | **6**（failed 0 / skipped 0） |
| 文档 / 切块 | 6 docs / 7 chunks |
| 水位 | `quote_events_id=80`、`quote_contracts_updated_at=1794971032` |
| 幂等重跑 | `discovered=0`（同内容不再重复写入、不再调用向量接口） |

已入库单据（管理员 `adminDocs` 清单）：

| docKey | 单号 | 状态 | 切块 |
|---|---|---|---|
| `quote_revision:12:0` | SZKT-20261117-0007 | sent | 2 |
| `quote_contract:1` | SZKT-20261116-0004 | signed | 1 |
| `quote_contract:6` | SZKT-20261117-0002 | finalized | 1 |
| `quote_contract:8` | SZKT-20261117-0003 | finalized | 1 |
| `quote_contract:9` | SZKT-20261117-0003 | void | 1 |
| `quote_contract:12` | SZKT-20261118-0006 | finalized | 1 |

**与「近 300 条」预期的差异（如实记录）**：本机库只有 19 个报价、9 个合同，其中落在关键状态的只有 **1 条 `sent` 报价 + 5 条 `finalized/signed/void` 合同 = 6 条**（其余 18 条报价是 `draft`、4 条合同是 `draft`，按设计不沉淀）。因此首轮回填 6 条是**数据量决定的正确结果**，不是回填漏单。生产库量级更大时会按 `BOOTSTRAP_LIMIT=300` 分页回填。

---

## 4. 层② 读取召回（真实浏览器）

环境：Playwright + Chromium（1440×1000，真实服务 + 真实商汤向量/重排），登录后进报价/合同模块。

### 4.1 报价详情页（SZKT-20261117-0007，sent）

| 检查项 | 结果 |
|---|---|
| 面板「历史报价参考」渲染 | ✅ 可见 |
| 召回请求 | ✅ `openjiuwenKb.recall` HTTP 200 |
| 召回内容 | ✅ 4 条配置相近的历史报价，每条带单号 + 合同号 + 状态（已定稿/已签署）+ 金额档（30–60 万 / 10–30 万）+ 客户别名（`客户-ab3236` 等） |
| 脱敏口径 | ✅ 面板右上角标注「金额按区间脱敏」，正文不含成本/毛利/真实客户名 |
| console / 网络错误 | **0 / 0** |

截图：`evidence/local-dev-verify/l2-01-quote12-recall.png`

### 4.2 「问一问」主动问答

提问「类似项目一般报多少？」，真实链路（向量召回 → 重排 → chat）：

| 项 | 结果 |
|---|---|
| HTTP / 耗时 | 200 / **4.8s** |
| 答案来源 | `source="kb"`，`degraded=null`（向量与重排均成功，未降级） |
| 引用 | 1 条（`quote_revision:12:0`），答案正文用 `[1]` 标注 |
| 内容质量 | 结论「知识库里只有一条同类项目报价记录，金额档 30–60 万 [1]」→ 依据 → **明确声明「样本只有这一条，不能代表一般水平」**（未编造成交率/均价） |

截图：`evidence/local-dev-verify/l2-02-qa-answer.png`；原始响应：`l2-qa-api-result.json`

### 4.3 合同详情页（CT-20261118-0001）

| 项 | 结果 |
|---|---|
| 面板可见 | ✅ |
| 召回请求 | ✅ HTTP 200 |
| console / 网络错误 | **0 / 0** |
| 正文口径 | ✅ 合同页召回正文明确写「合同正文法务条款不在知识库同步范围内（合同保密义务）」「签署证据以线下签署文件为准，系统内仅记录状态」 |

截图：`evidence/local-dev-verify/l2-04-contract10-recall.png`

---

## 5. 层③ AI 动作层（真实浏览器逐项实测）

统一环境：报价 12（SZKT-20261117-0007）详情页「AI 起草 / 审查 / 试算」卡片 + 新建报价页「知识库起草参考」卡片。三项均为**只产建议、不落库**。

### 5.1 AI 审查 ✅（本次落到「规则降级」态，功能正常）

| 项 | 结果 |
|---|---|
| 触发 | 面板「审查」tab，真实点击 |
| HTTP | **200**（`openjiuwenKb.review`） |
| 结论来源 | `source="rule"`、`degraded="ai"`（AI 归纳因上游失败降级，规则结论完整保留） |
| 规则 findings | 1 条 warning：`完整性 · 对客呈现层完全未配置：发送前建议至少补付款条件与联系人`（0 阻断 / 1 警告） |
| 溯源 | 4 条引用（合同 6/8/9/12 的历史合同快照，带单号/金额档/状态） |
| UI 呈现 | 「规则检查发现 0 处阻断、1 处警告。AI 归纳暂不可用，以上为规则结论。」 + 角标「规则检查（AI 归纳不可用）· 参考了 4 单历史 · AI 降级」 |

截图：`l3-01-review-result.png`；原始响应 `l3-review-api-result.json`；页面文本 `l3-review-page-text.txt`

> 上游 `deepseek-v4.1-flash` 本轮多次 502/超时，AI 归纳始终未恢复 → 按用户口径「规则降级态属已知且功能正常即算通过」。断言验证：AI 未新增任何 finding（findings 全部来自确定性规则），未把上游错误文本透给用户。

### 5.2 AI 试算 ✅（金额确定性、与报价单一致）

| 项 | 结果（两次运行，覆盖两种态） |
|---|---|
| HTTP | **200** |
| 含税总价 | **¥402,588**（cents 402588）——与报价单「价税合计 ¥402,588.00」**完全一致** |
| 未税 / 税额 | ¥379,800 / ¥22,788 |
| 金额档 | **30–60 万** |
| 税目构成 | 4 类：`service_6` 6%（税额 ¥22,788）、`hardware_13` 13%（¥0）、`software_license_13` 13%（¥0）、`tech_dev_0` 0%（¥0） |
| 确定性标注 | UI 明确「金额来自服务端确定性公式 · 对照 3 单历史」 |
| AI 汇总文字 | 第 1 次运行：**成功**（"报价试算汇总 / 税目构成 / 折扣口径 / 历史对照" 四段，且自述「以上数字均取自本次计价结果，未做改动」）；第 2 次运行：`degraded="ai"`、`narrative=null`，**数字仍完整** |

截图：`l3-02-estimate-result.png`（AI 汇总成功态）；原始响应 `l3-estimate-api-result.json`（降级态，含确定性数字）；页面文本 `l3-estimate-page-text.txt`

### 5.3 AI 起草 ✅

| 项 | 结果 |
|---|---|
| 入口 | 新建报价页「知识库起草参考」卡片，输入需求文本后点「参考历史起草」 |
| HTTP | **200**；`source="kb"`、`degraded=null` |
| 产出 | 标题「智能客服平台建设项目报价草稿建议」+ 概述；**8 条建议条目**（含 kind/人天/说明/evidence）；**9 条待确认问题**；「历史模式」归纳；「参考了哪几单（3）」引用 |
| 人工确认边界 | 卡片头标注「建议需人工确认」，条目区标注「供人工确认，未写入明细」，footer 明确「不是正式明细；确认后请回到『估算工作量与报价』生成可编辑明细」 |
| 溯源 | 3 条引用（`[1]` sent 30–60 万 / `[2]` signed 10–30 万 / `[3]` finalized 10–30 万） |

截图：`l3-03-draft-result.png`；原始响应 `l3-draft-api-result.json`（items 7 / questions 9 / citations 3）；页面文本 `l3-draft-page-text.txt`

### 5.4 本轮 UI 汇总断言（脚本输出，`l3-ui-results.json`）

```
review:      规则结论=true 参考历史=true 阻断警告=true AI归纳降级=true
estimate:    含税总价=true 金额档=true 税率=true 确定性=true ¥402,588=true 30–60万=true
draft:       建议条目=true 参考了哪几单=true 待确认问题=true 空库提示=false
kbCalls:     200 recall, 200 status, 200 review, 200 estimate, 200 draft
consoleErrors=0    networkFailures=0
```

---

## 6. 开关开启态下的测试与构建

### 6.1 KB 专项测试（5 文件）

```bash
npx vitest run api/services/openjiuwenKbSanitizer.test.ts api/services/openjiuwenKbSync.test.ts \
  api/services/openjiuwenKbService.test.ts api/integrations/sensetimeRetrieval.test.ts \
  api/services/openjiuwenKbActions.test.ts
→ Test Files 5 passed (5) | Tests 35 passed (35) | EXIT=0
```

日志：`evidence/local-dev-verify/vitest-kb-suite.log`

### 6.2 构建

```bash
pnpm build        # tsc -p tsconfig.server.json && vite build && esbuild api/boot.ts ...
→ EXIT=0；vite ✓ 3132 modules transformed，built in 11.10s
```

产物核对：

- `dist/boot.js` 含 `draftWithKb` / `reviewQuoteWithKb` / `estimateWithKb`（服务端层③进入产物）；
- `dist/public/assets/OpenjiuwenKbPanel-B6GvBfgU.js` 存在（前端召回面板独立 chunk）；
- `dist/public/assets/QuoteDetail-DtZFW1MG.js` 含「AI 起草 / 审查 / 试算」文案；
- `QuoteBuilder-*.js` 含「知识库起草参考」；`ApiSettings-*.js` 含知识库状态卡文案。

日志：`evidence/local-dev-verify/pnpm-build.log`

---

## 7. 发现的问题（如实记录 + 处理状态）

### 7.1 「AI服务繁忙」瞬时 500（限流行为，非缺陷；建议改进）

- 现象：面板首次点「审查」偶发 500，body 为 `AI服务繁忙，请稍后重试`，堆栈落在 `api/services/aiResources.ts:48 acquireAiSlot`。
- 根因：本地 AI 资源策略为**单用户 default lane 并发上限 1**（`entry.active >= 1` 即拒绝）+ 每用户 10 次/分钟 + 全局并发 2。报价详情页上还有其它 AI 组件在加载，占住唯一 lane 时点「审查」就会被拒。
- 处理：**间隔 60 秒重试即 200**（本次已验证两次，见 §5.1）。功能本身正常，非上游 502。
- 建议（未实施，需授权）：面板对 `busy` 做自动重试/倒计时提示，或让审查走 `withAiLane("fast")`，避免与页面其它 AI 组件争同一 lane。

### 7.2 合并态必须按 §1.2 重建（已修复，但需写进协作约定）

首轮按 `stash@{0}` 快照合并会同时丢 `env.ts` 的 KB flags、丢 `src/lib/xlsx/` 未跟踪目录、并把 `QuoteContract.tsx` 退回旧 content 结构 → 一次验证里出现 3 个"疑似功能缺陷"，实际全是合并态搭错。**后续任何人做合并态验证都必须：code 工作区当前状态为基线 + `work/ojkb-hunks*.py` 打分支改动，不要用历史 stash 快照。**

### 7.3 本地 dev 不自动同步（待决策）

`startOpenjiuwenKbWorker()` 只在 `env.isProduction` 块内调用，本地 dev 不会自动轮询，只能手动 `syncNow`。若希望本地也自动增量，需要把 worker 启动移出生产块并受 `FEATURE_OPENJIUWEN_KB_SYNC` 控制——属代码改动，需大管家确认后做（本次未改）。

### 7.4 上游不稳定（已知，继续存在）

`deepseek-v4.1-flash` 本轮多次 502/EOFE：审查 AI 归纳 2/2 降级、试算 AI 汇总 1 成功 1 降级、起草 1 次成功（`degraded=null`）。降级链覆盖良好（数字/规则结论从不丢，UI 如实标注降级来源）。

### 7.5 数据量差异（非缺陷）

本机库关键状态单据仅 6 条（1 sent 报价 + 5 合同），与任务描述的「近 300 条」不符——是库内数据量决定的。生产库量级更大。

---

## 8. 交付物与复现

```
分支：feat/openjiuwen-kb-planA @ 7eb5b35（未新增业务代码改动；本次仅新增验证证据与报告）
报告：D:/agent/fde_v2/openjiuwen-kb-planA-20261118/本地dev验证报告.md
证据：D:/agent/fde_v2/openjiuwen-kb-planA-20261118/evidence/local-dev-verify/（含 README 索引）
仓库内副本：docs/verification/openjiuwen-kb-local-dev-20261118/（已提交到分支）
```

复现步骤：

```bash
cd D:/agent/fde_v2/worktrees/openjiuwen-kb
# 1) 合并态（见 §1.2）
# 2) 开关：.env 内 FEATURE_OPENJIUWEN_KB=true / FEATURE_OPENJIUWEN_KB_SYNC=true（本地，勿提交）
DEV_PORT=3100 FEATURE_OPENJIUWEN_KB=true FEATURE_OPENJIUWEN_KB_SYNC=true npx vite --port 3100 --strictPort
# 3) 首轮回填：管理员开 API 设置页「报价知识库」卡 →「立即同步一轮」，或 tRPC openjiuwenKb.syncNow({batch:50})
# 4) 浏览器脚本：evidence/local-dev-verify/*.mjs（l2-verify / l2-contract-verify / l3-ui-verify / l3-review-only）
# 5) 测试与构建：见 §6
```

**注意**：AI 限流 10 次/分、单用户 default lane 并发 1 —— 连续触发三个动作需间隔约 60 秒；脚本里已内置等待。

---

## 9. 未验证 / 残余风险

1. 未在生产环境打开开关（按授权边界，生产仍默认 `false`）。
2. 未验证大规模（>1 万切块）下召回性能；当前按 metadata 过滤 + 上限 5000 切块。
3. 未验证移动端窄屏下三 tab 布局（沿用既有响应式卡片，风险低）。
4. 未验证商汤额度/并发档位的业务上限（本轮调用数很少，未触及额度）。
5. 合同页 SaaS 老数据（合同 1/2 为旧 `template` 结构）在新页面代码下的兼容性未单独验证（本次用新结构合同 10 验证召回正常）。

## 10. 回滚

- 代码：本次未新增业务改动；如需回退整个功能，`git revert 7eb5b35`（层③）、`git revert 24991de`（层①②）。
- 运行期：`FEATURE_OPENJIUWEN_KB=false` + `FEATURE_OPENJIUWEN_KB_SYNC=false` → 面板与入口整块不渲染，worker 不启动。
- 数据：知识库为新增表（`openjiuwen_kb_docs/chunks/sync_jobs/sync_state`），关闭开关后不再读取，可保留；如需清理不影响业务表。
- 本地环境：`.env` 中删掉两行即可；验证用 DB 副本 `worktrees/openjiuwen-kb/fde_training.db` 可丢弃。
