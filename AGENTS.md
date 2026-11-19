# AGENTS.md（任何 AI/人协作开发者必读）

1. 先读 `docs/项目协作与质量规则.md`（R1–R11 全部适用）。
2. 接入智能体/工作流（openJiuwen AI 中台）前，必须读并遵循 `docs/ai-middle-agent-integration-spec.md`：
   - 只在注册表加 moduleKey，调用处用 `resolveTargets(moduleKey)`；
   - 只绑定平台稳定 ID（agentId/workflowId），不持久化名称或渠道短码；
   - 每次调用按 `docs/ai-middle-audit.md` 落审计。
3. 开工前 `node scripts/preflight-gate.mjs --init --scope ...`，收尾跑同范围门禁 + 真实客户端 `ui-smoke`。
4. 默认只落本地测试环境，不碰生产（218.23.116.223 / fde-v2.service），不 `git add -A`。
