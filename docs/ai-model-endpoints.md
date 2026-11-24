# 模型接口与兜底（多连接 + 首选/兜底模型）

- 版本：v1（2026-11-24）· 入口：`/ai-middle` → 「设置」Tab → 「模型接口与兜底」卡
- 相关代码：`contracts/aiService.ts`、`db/ai-endpoint-schema.ts`、`api/services/aiServiceConfig.ts`、`api/services/aiFallback.ts`、`src/components/settings/SenseTimeSettingsCard.tsx`

## 1. 数据结构

| 表 | 作用 |
| --- | --- |
| `ai_service_configs`（单例） | 总开关 `enabled`、`version`、`thinking_enabled`（深度思考）、录音模型（`ASR_MODEL` 环境默认） |
| `ai_model_endpoints` | 每条接口连接：`label` / `base_url` / Key 密文 / `model`（首选模型）/ `fallback_model`（兜底模型）/ `priority`（0=首选连接）/ `enabled` / 单条检测结果 |
| `schema_migrations` | 记录 `20261124_ai_model_endpoints_v1`；连接表按需自建（幂等），部署无需额外脚本 |

- 最多 5 条连接（含首选）：再多只会把「全部失败」时的等待时间拉长。
- 连接顺序（`priority` 升序）= 优先级；同一连接内先首选模型、后兜底模型。
- Key 走与商汤 Key 同一主密钥（`AI_CONFIG_ENCRYPTION_KEY`）的 AES-256-GCM 加密，页面与接口都不回显。

## 2. 调用链路

`resolveAiChain()` 产出实际调用顺序：

```
首选连接 · 首选模型 → 首选连接 · 兜底模型 → 兜底连接 1 · 首选模型 → ……
```

- `resolveAiConfig()` = `resolveAiChain()[0]`，旧调用点行为不变。
- 表里没有连接行时回退旧的单连接配置（库 → `.env`），升级后无需重配。
- 有连接行但全部停用 → 直接报「没有启用的模型连接」，**不会**偷偷用旧单例或环境变量。

## 3. 兜底边界（重要）

`api/services/aiFallback.ts` 的 `openAiCall()` 只在**请求发起阶段**切换：连不通、401/403、5xx、超时、429。

- 已开始向浏览器输出（尤其 SSE）后**不再切换**：半截内容与重复计费比一次失败更难解释。
- 取消（AbortSignal）不重试；配置缺失、停用、本机并发/配额限流（`AiServiceError.code = busy`）也不换连接。
- 最多尝试次数：`AI_FALLBACK_MAX_ATTEMPTS`（默认 3，即「首选 + 兜底」量级）。每次尝试独立占用 AI 并发槽位，失败即释放。
- 每次切换只落一行结构化日志（`event=ai_fallback`），记录链路序号、模型与错误类别，不落响应体/Key。

## 4. 保存与检测

- 「检测并保存」会逐条真实调用启用连接的首选模型（首选通过才继续测兜底模型）；
- 全部启用连接都不通过 → 拒绝写入并保留原配置；
- 单条不通过仍保存，只是该连接标红——备用网关可以先配好、可用时再启用；
- 单条「检测」与「获取模型列表」只针对该连接的地址与 Key；未填新 Key 时用已保存的 Key。
