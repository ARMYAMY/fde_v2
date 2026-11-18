# 本地 dev 三层验证证据索引（2026-11-18）

对应报告：`../../本地dev验证报告.md`（分支 `feat/openjiuwen-kb-planA` @ `7eb5b35`，合并态搭法见报告 §1.2）

环境：本地 dev（`npx vite --port 3100`，`FEATURE_OPENJIUWEN_KB=true` / `FEATURE_OPENJIUWEN_KB_SYNC=true`，本地 DB 副本），真实商汤向量/重排/对话上游。生产未触碰。

## 层① 写入沉淀

| 文件 | 内容 |
|---|---|
| （报告 §3） | 首轮回填 `discovered 6 / synced 6 / failed 0`，幂等重跑 `discovered 0`；水位 `quote_events_id=80` |

## 层② 读取召回（真实浏览器 Playwright）

| 文件 | 内容 |
|---|---|
| `l2-01-quote12-recall.png` | 报价 12 详情页「历史报价参考」面板：4 条相近历史 + 单号/合同号/金额档/客户别名 |
| `l2-02-qa-answer.png` | 「问一问」输入「类似项目一般报多少？」的问答 UI |
| `l2-qa-api-result.json` | 同上问答的真实响应：`source=kb`、`degraded=null`、4.8s、1 条引用、答案正文 |
| `l2-04-contract10-recall.png` | 合同 10 详情页「历史报价参考」面板（合同口径说明：法务条款不入库） |
| `l2-03-contract-list.png` | 合同列表页可用性（导航检查） |

## 层③ AI 动作（真实浏览器 + API 双证据）

| 文件 | 内容 |
|---|---|
| `l3-01-review-result.png` | AI 审查结果：规则结论 + 「规则检查（AI 归纳不可用）· 参考了 4 单历史 · AI 降级」+ 1 条 warning findings |
| `l3-review-api-result.json` | 审查原始响应：`source=rule`、`degraded=ai`、findings 1、citations 4 |
| `l3-review-page-text.txt` | 审查面板渲染后的页面文本 |
| `l3-02-estimate-result.png` | AI 试算：含税总价 ¥402,588 / 金额档 30–60 万 / 税目 4 类 / 「金额来自服务端确定性公式」+ AI 汇总成功态 |
| `l3-estimate-api-result.json` | 试算原始响应（降级态那次）：`grandTotal=402588`、`totalTax=22788`、`amountBandLabel=30–60 万`、`degraded=ai` |
| `l3-estimate-page-text.txt` | 试算面板渲染后的页面文本（含 AI 汇总四段） |
| `l3-03-draft-result.png` | AI 起草卡片：标题 + 8 条建议条目 + 「建议条目（8，供人工确认，未写入明细）」 |
| `l3-draft-api-result.json` | 起草原始响应：`source=kb`、`degraded=null`、items 7、questions 9、citations 3 |
| `l3-draft-page-text.txt` | 起草卡片完整渲染文本（含 9 条待确认问题、参考了哪几单） |
| `l3-ui-results.json` | 浏览器脚本断言汇总：三动作 kbCalls 全 200、`consoleErrors=0`、`networkFailures=0` |

## 测试与构建（开关开启态）

| 文件 | 内容 |
|---|---|
| `vitest-kb-suite.log` | KB 专项 5 文件 **35/35 通过**，EXIT=0 |
| `pnpm-build.log` | `pnpm build` **EXIT=0**，vite `3132 modules transformed`，`built in 11.10s` |
| `dev-server.log` | 本地 dev 进程日志（含 vite 启动、模块解析错误修复过程） |

## 复现脚本（不提交业务改动，仅证据）

| 文件 | 用途 |
|---|---|
| `l2-verify.mjs` | 层②：报价页召回 + 问一问 + 合同列表（Playwright） |
| `l2-contract-verify.mjs` | 层②：合同详情页召回（Playwright） |
| `l3-ui-verify.mjs` | 层③：审查 / 试算 / 起草三动作全流程（Playwright） |
| `l3-review-only.mjs` | 层③：只验审查（用于限流后单点复测） |

## 未提交/未记录项

- `.env`（含开关值）**未提交**，也未在报告/日志中记录任何密钥值。
- 本地 DB 副本 `fde_training.db` 与其密码重置未提交。

## 已知问题（详见报告 §7）

1. 「AI服务繁忙」瞬时 500 属本地 AI 限流（单用户 default lane 并发 1），间隔 60s 重试即 200 —— 非功能缺陷，建议面板加自动重试。
2. 合并态必须用「code 工作区当前状态 + `work/ojkb-hunks*.py`」重建，用历史 stash 快照会引入 3 个假缺陷。
3. 本地 dev 不自动跑 KB worker（启动逻辑在 `if (env.isProduction)` 块内），只能手动 `syncNow`。
4. 上游 `deepseek-v4.1-flash` 仍不稳定：审查 AI 归纳本轮始终降级、试算 AI 汇总 1 成功 1 降级、起草成功。
