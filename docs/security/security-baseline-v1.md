# FDE Workspace 安全基线 v1 发布记录

发布日期：2026-10-09  
部署分支：`codex/workspace-security-baseline`  
代码提交：`c8c9879e35035c16d1f35820fd99cb17c2add4b8`  
生产端口：`18890`  
保护端口：`18891`（未修改，发布前后均为 PID 60401）

## 已部署的四项修复

1. JWT 签发与验证统一使用经过强度检查的 `APP_SECRET`，删除代码和部署脚本中的可用默认密钥。
2. 账号采用 `pending / approved / rejected / disabled` 状态模型，状态、角色与密码变更会递增 Token 版本。
3. 遗留 `generateTask` Router 已停止注册；浏览器不能写 Worker 状态或结果；分析任务增加创建人和并发版本。
4. AI 行动项改为候选审核流程；AI 不再直接写正式行动项，只有授权人员接受候选后才能在事务中生成或补充证据。

## 生产构建与迁移

- 最终发布目录：`/root/fde-app-dev/releases/security-c8c9879-final/dist/`
- 最终 `boot.js` SHA-256：`7d7f024094a10bca4e6ac4098ecf1a230f7da5c96dffd669b38f6d2e193b3f6e`
- 运行配置：`/root/fde-app-dev/.env.security`，权限 `0600`；发布记录不保存密钥值或摘要。
- AI 功能开关：生产显式启用 `VISIT_AI_ANALYSIS_ENABLED=true`；缺失时生产默认关闭。
- 数据库备份：`/root/fde-app-dev/backups/security-baseline-pre-20261009.db`
- 迁移验证副本：`/root/fde-app-dev/backups/security-baseline-migration-test-20261009.db`
- 端到端验收副本：`/root/fde-app-dev/backups/security-baseline-e2e-20261009.db`
- 旧构建备份：`/root/fde-app-dev/backups/dist-security-pre-20261009/`
- 旧 watchdog 备份：`/root/fde-app-dev/backups/watchdog-security-pre-20261009.sh`

已执行迁移：

- `20261009_security_auth_v1`
- `20261009_security_tasks_v1`
- `20261009_security_candidates_v1`

三项迁移已先在生产数据库副本上连续执行两次；第二次未产生额外业务数据。生产执行后 `quick_check=ok`，外键异常为 0。

## 验收证据

- `pnpm test`：10 个测试文件、31 项测试通过。
- `pnpm check:server`：通过。
- `pnpm build`：通过。
- 生产运行命令：`node releases/security-c8c9879-final/dist/boot.js`。
- 18890 `/api/trpc/ping`：HTTP 200。
- 18890 首页：HTTP 200，加载最终资源 `index-D0KOMbFc.js`。
- `generateTask.updateProgress`：HTTP 404，公开执行写入口不存在。
- 未登录访问 `candidate.inbox`：HTTP 401。
- 隔离副本端到端验证：禁用后旧 Token 失效、重新启用后旧 Token 不复活、重新登录成功。
- 隔离副本端到端验证：候选接受成功，重复接受返回冲突且只产生一个正式行动项。
- 隔离副本端到端验证：`attach_evidence` 仅更新证据和建议，未改变正文、归属、截止日期、正式优先级或状态。
- 隔离副本端到端验证：无审核权限成员读取候选证据返回 403，审计记录完整。
- 缺失密钥启动：失败关闭，退出码 1。
- 历史默认密钥启动：失败关闭，退出码 1。
- 运行时密钥长度：96 字节；未记录密钥内容。
- 18891 发布前后均为原 `uvicorn` 进程，HTTP 200。

生产数据核对：

- 用户 13：`approved=12`，`pending=1`，未自动启用账号。
- 正常管理员 3。
- 客户/拜访记录 15。
- 分析任务 1，迁移前后数量一致。
- 正式行动项 0，AI 候选 0；本次迁移未生成业务对象。

## 安全回滚规则

不得启动发布前的旧构建，因为它包含已修复的认证、任务或 AI 正式数据边界问题。

- JWT 配置错误：修复 `/root/fde-app-dev/.env.security`，保持服务失败关闭，不能换回旧默认密钥。
- AI 候选异常：将 `VISIT_AI_ANALYSIS_ENABLED=false` 后重启安全构建；已有资料和结果仍可读取。
- 前端异常：继续保留本安全后端，修复前端构建后再发布。
- 数据库异常：停止 18890，使用一致性备份恢复，仍只启动包含全部安全修复的构建。
- 安全构建自身故障且暂无可用安全替代：保持 18890 暂停，修复后恢复；不得启动旧漏洞版本。

## 已知非阻断项

- 完整前端 `tsc -b` 仍存在本轮之前的历史类型债务；本轮服务端检查、生产构建和新增文件均通过。
- `pnpm audit --prod` 报告 1 项中等级传递依赖问题：`mammoth -> argparse -> sprintf-js`，上游当前没有修复版本。本轮不删除文档解析能力，后续单独评估替代或隔离输入资源限制。
- 前端主包仍有大于 500 kB 的构建提示，属于性能优化项，不影响本安全基线。

