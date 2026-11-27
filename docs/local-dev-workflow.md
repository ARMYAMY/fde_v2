# 开发环境准备

日常协作按[开发流程](team/GIT_WORKFLOW.md)，服务器路径和操作按[运维手册](../scripts/local-ops/README.md)。本页只说明获准开发环境的准备，不是本机正式测试或线上发布操作单。

## 先核对环境

1. 先确认[流程启用状态](team/GIT_WORKFLOW.md#基线与任务)，启用后从最新 origin/dev-architecture 建 codex/账号-Issue编号-描述 分支和独立任务工作树，记录完整 SHA。确认没有混入他人的 .env、数据库和依赖；服务器管理区仅有历史快照，本轮未初始化或复核。
2. Node 24 与 pnpm 按所选环境登记；现有 CI 固定 pnpm 9.15.9，锁文件格式为 v9。不要因历史文档写过 pnpm 12 就修改锁文件或全局升级。
3. 依赖由获准的开发环境准备。下载阶段可用 pnpm install --frozen-lockfile --ignore-scripts；SQLite 等原生依赖应在对应平台的受控环境准备，再核对实际版本。不得在主服务目录安装或重建依赖。
4. 独立配置显式指定 DATABASE_PATH、PROJECT_FILE_ROOT、APP_SECRET 和开发端口；密钥至少 32 字节，使用合成数据和开发专用凭据，明确所有真实模型、外部写入和 Worker 开关。

## 全新合成库

只对事先确认不存在、专属于本任务的新库初始化基础表，工具入口为 pnpm db:push。不能把目标指向已有开发库或主库，不能加 --force 自动删除工具认为多余的表。没有明确空库检查的脚本不得直接使用。

可用 db/seed.ts、db/seed-modules.ts 准备内置合成示例，但须先审阅与本任务版本相符的初始化顺序。知识检索另执行 db/migrate-knowledge.ts 及 db/rebuild-knowledge.ts；人员库按 db/migrate-staff-schema.ts。已有库升级先在副本验证本次实际需要的迁移，不运行 push/seed 覆盖它。

测试账号只在该合成库创建和审批，真实账号仍按正常注册/审批流程。本页不提供对主库直接提权的 SQL。

## 启动与停止

配置和合成库就绪后，在登记的独立开发实例使用运维手册中的 `node --env-file=... scripts/dev-watch.mjs --host 127.0.0.1 --port ... --strictPort`。登录路由为 `/#/login`。前台 Ctrl+C 只停止本任务进程；端口被占先查归属，不杀别人的进程。

后端热重启细节见[开发托管器说明](local-dev-loop.md)。开发观察不等于正式测试通过，源码工作树也不等于运行与数据隔离。

## 正式验证与提交

正式自动测试和发布构建按[测试说明](../tests/README.md)在 GitHub 隔离 CI 执行；本机开发不绕过环境守卫。纯文档只检查内容、链接、示例、范围和差异，不启动应用。

按明确清单暂存、检查 cached 差异、普通推送任务分支，再通过普通 PR 评审合入 dev-architecture；集成验收后另开晋级 PR 到 main。main 改动按流程经 PR 回流，两个长期分支保留。合并、部署和业务验收分别记录，不在本地合并共享主干，也不因开发成功获得线上授权。
