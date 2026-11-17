# fde_v2 事故与返工登记（INCIDENT REGISTER）

> 与 `docs/项目协作与质量规则.md` 配套。每次 Bug/返工/回滚后补一行，标注触发规则编号，防止同类问题重复支付成本。
> 统计口径：2026-11-11～11-18；证据来自 git 历史、`D:/agent/fde_v2/*/REPORT.md`、GitHub issues 与 OpenViking 事件记忆。

| # | 日期 | 事件 | 类型 | 影响 | 根因（规则） | 证据 |
|---|---|---|---|---|---|---|
| 1 | 11-17 | 价目表历史版本前端改动被误发生产，随后完整回滚 | 越权发布/回滚 | 生产 dist 被替换后回滚；服务未重启、库未动 | 未区分本地验收与生产发布，缺发布授权门（R10） | OpenViking `events/2026/11/17/价目表改动误发生产回滚.md`；`pricebook-history-20261117/REPORT.md` |
| 2 | 11-17 | 生产报 `no such column: s.profile_key` | 数据事故 | 报价复盘/估算链不可用 | 生产库被旧结构库文件覆盖回滚 + 进程内迁移缓存不校验真实 schema（R5） | `profilekey-fix/REPORT.md` |
| 3 | 11-16 | 生产库 schema 从 10 迁移回退为 4，75 表/旧结构 | 数据事故 | 生产数据形态被旧库覆盖 | 发布/同步脚本用 `cp -p` 批量复制，数据库被当普通文件覆盖；无 DB 护栏（R5） | OpenViking `entities/项目/fde_v2_deployment.md` 2026-11-16 记录 |
| 4 | 11-15 | admin 共享账号被多人先后改密，scrypt 不可恢复 | 凭据事故 | 管理员被锁，需重置并广播 | 多人共用 admin、无凭据所有权与变更通知（R1/R10） | OpenViking `events/2026/11/15/admin密码事故与重置.md` |
| 5 | 11-15 | 公网报价预览 414：22KB URL 超过 Apache 8190 字节 | 集成边界 | 25 条报价中 14 条公网预览失败、保存按钮被禁用 | 设计未核对代理请求行限制；大对象放 GET URL（R4/R6） | `deploy-evidence-20261115/报告.md` |
| 6 | 11-16 | 确认单发布时前端 dist 已替换但服务仍跑旧 API | 版本漂移 | 新前端调用新接口 404，混态上线 | 只比对静态文件、未校验运行版本与 API 同版（R10） | `deploy-quote-confirmation-20261116/DEPLOY-REPORT.md` |
| 7 | 11-16/17 | 合同页 UI 两轮重做（先视觉重排，后按真实合同模板改 11 章+附件） | 返工 | 两轮设计/开发/截图验收 | 任务开始未锁定真实模板与设计规范，需求中途变更（R1/R7） | `contract-ui-review/progress.md`、`contract-align-20261117/REPORT.md` |
| 8 | 11-17 | 合并后合同详情状态轨迹重复渲染两次 | 合并残留 | 页面重复 UI | 多 lane 并行改同一文件，合并后无“重复元素/幽灵代码”检查（R2/R6） | `dialog-theme-20261117/progress.md` |
| 9 | 11-16/17 | 报价模块 5 条 lane 并行，BuilderPanel/BuilderItemsEditor 冲突，主树 161 个 dirty 文件 | 协作冲突 | 手工解冲突、提交夹带他人改动、tsc 被半成品阻塞 | 无 worktree/文件所有权强制，提交不按范围（R2/R10） | `merge-status-20261116.md`；`git log` 9 条 `merge(lane)`；当前 `git status` |
| 10 | 11-17/18 | 手机端反复修：合同明细逐字竖排、标题孤字换行、报价操作栏藏按钮、审计表横向溢出 | UI Bug | 用户手机验收退回 | 只验桌面/脚本 200，无 390 宽与真实客户端门禁（R4/R7） | `contract-ui-review/progress.md`；本轮截图对比 |
| 11 | 11-17/18 | 文案改动导致测试断言失败；llm.ts 错误文案变化导致 projectAiWorkflow 失败；真实联调测试因测试库删单失败 | 测试漂移 | 门禁红、误判代码坏 | 断言绑定易变文案、真实外部依赖测试混入默认套件（R6） | 提交 `498df93`；本轮 `quoteBuilderFlow`/`projectAiWorkflow` 修复 |
| 12 | 11-17 | 中台配置仅 `.env` 明文、无管理页、无调用审计 | 运维化欠账 | 无法灰度/统计/一键降级 | MVP 只做链路，未同步做配置与可观测（R8/R9） | `openjiuwen-integration/todo-*.md`；本轮 `AiMiddle` 统一页 |
| 13 | 11-18 | 审计 v1 迁移“已记账即 return”，导致 v2 补列永不执行 | 迁移 Bug | 新字段无法落库 | 迁移函数把版本早退写成整体 return（R5） | 本轮修复 `db/openjiuwen-call-schema.ts` |
| 14 | 11-18 | 估算/刷新中断后重复调用模型、结果丢失 | 幂等 Bug | 重复计费、用户等待 | 任务状态绑在组件 mutation，无 requestId 幂等（R9） | `estimate-recovery-20261117/REPORT.md`、`ai-task-recovery-20261118/REPORT.md` |
| 15 | 11-17 | 首屏 JS 未压缩、单包 1.89MB，加载慢（issue #43/#83） | 性能欠账 | 用户多次反馈慢 | 无性能预算门禁（R3/R4） | GitHub #43、#83 |
| 16 | 11-17/18 | 公网 Tailscale Funnel 跨境链路 12–37KB/s，页面打不开 | 环境坑 | 手机验收受阻 | 网络路径/限速未进 runbook，默认假设公网可用（R1） | 本轮实测；`fde_v2_deployment` 2026-11-16 记录 |

## 规律（用于季度复盘）

1. **数据/凭据类事故影响最大**：3 起（#2/#3/#4），都是“共享环境 + 覆盖式操作 + 无护栏”。
2. **返工集中在 UI 规范与并行协作**：6 起（#7/#8/#9/#10/#15 及本轮审计页重构前一版）。
3. **测试/版本漂移造成“假红/假绿”**：3 起（#6/#11/#13）。
4. **AI 中台类问题从“链路”转向“运维化”**：配置、审计、幂等、降级观测是下一阶段重点。
