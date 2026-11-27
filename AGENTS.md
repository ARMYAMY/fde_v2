# FDE 工作规范

先读[开发流程](docs/team/GIT_WORKFLOW.md)和[架构／模块导航](docs/architecture/README.md)；操作服务器前再读[运维手册](scripts/local-ops/README.md)。

- 先读真实 Issue，确认负责人、范围和验收；涉及安全、并发、数据或外部依赖时，说明风险、防护和验收方式。
- 普通任务在[流程启用](docs/team/GIT_WORKFLOW.md#基线与任务)后从最新 `origin/dev-architecture` 建 `codex/账号-Issue编号-描述` 分支和独立工作树，记录完整基线 SHA；Issue #112 引导与紧急修复按明确例外基线执行。
- 先按[模块地图](docs/architecture/module-map.md)找入口、公共影响及测试；保留他人改动，只暂存本任务清单，不强推、不 rebase 或重写共享历史。
- 开发及验证遵循[质量规则](docs/项目协作与质量规则.md)；正式测试与构建按[测试说明](tests/README.md)在隔离 CI 执行，文档只检查内容、链接、示例和差异。
- 修改 UI 先读[视觉规范](docs/ui-design-spec.md)；接入 AI 中台先读[接入规范](docs/ai-middle-agent-integration-spec.md)和[审计要求](docs/ai-middle-audit.md)，复用现有组件、权限和入口。
- 普通任务 PR 回 `dev-architecture`，集成验收后另开晋级 PR 到 `main`；非作者评审，维护者核对最新候选和适用 CI 后合并。main 改动及时经 PR 回流，两个长期分支不自动清理。
- 不提交私钥、真实配置、数据库、客户资料、日志或发布包。源码工作树只隔离代码，运行配置、端口、数据库、附件、凭据和后台任务另行隔离。
- 服务器操作前核对环境、版本、备份和恢复方法；AI Agent 仅在本次具体授权范围操作真实环境和数据，不沿用一次发布授权执行后续发布。
- 把修改、完整 SHA、验证、评审和实际发布状态写回 Issue/PR；合入集成分支、晋级 main、部署和业务验收分别记录，未运行不得记为通过。
- 禁止使用任何脚本批量删除文件或目录；只能使用 `Remove-Item` 逐个明确文件删除，必须批量删除时停止并让用户手动确认。
