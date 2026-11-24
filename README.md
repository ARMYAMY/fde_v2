# Dauto · AI FDE 客户培训作战台

面向 FDE 团队的客户知识库、项目协作、报价与合同工作台。前端与后端同进程部署，数据落本地 SQLite。

## 项目文档

- 文档导航：[`项目文档/00-文档导航.md`](项目文档/00-文档导航.md)
- 本地开发闭环：[`docs/local-dev-workflow.md`](docs/local-dev-workflow.md)
- 协作与质量规则（R1–R11）：[`docs/项目协作与质量规则.md`](docs/项目协作与质量规则.md)
- AI 中台接入规范：[`docs/ai-middle-agent-integration-spec.md`](docs/ai-middle-agent-integration-spec.md)
- 共创与 PR 流程：[`CONTRIBUTING.md`](CONTRIBUTING.md)

客户资料、发布包、验收截图和一次性工具统一保存在本地 `本地资料` 目录，该目录不提交到 Git。

## 技术栈

- **前端**：React 19 + TypeScript + Vite + Tailwind CSS + shadcn/ui
- **后端**：Hono + tRPC 11 + Drizzle ORM
- **数据库**：SQLite（`better-sqlite3`），通过 `DATABASE_PATH` 指定库文件，默认 `./fde_training.db`
- **测试**：Vitest（单测/集成）+ Playwright（真实客户端冒烟与 E2E）

> 根目录 `mysql2` 仅被 `db/create-missing-tables.ts`、`db/migrate-tables.ts` 两个历史脚本引用，不在运行时、构建与发布链路中。历史 Railway/MySQL 部署方式已废弃。

## 本地开发

要求 Node 20+（开发机实测 24.x）与 pnpm 12.x。

```bash
pnpm install --frozen-lockfile
cp .env.example .env      # 至少设置 APP_SECRET（≥32 字节随机值）
pnpm dev                  # Vite + Hono 同端口：http://localhost:3000/
```

- 登录页：`http://localhost:3000/#/login`（HashRouter，路径必须带 `#`）
- 注册后账号默认 `pending`，本地库可手工改为 `approved` 后登录（见 `docs/local-dev-workflow.md`）
- 本地库是仓库根目录的 `fde_training.db`（已被 `.gitignore` 忽略），**不要**指向生产库

全新库初始化（仅本地或明确授权的新实例；不要把 `DATABASE_PATH` 指向已有数据的库）：

```bash
pnpm db:push                       # 按 db/schema.ts 建表
pnpm exec tsx db/seed.ts           # 示例客户 + 对应 customer_groups（空库初始化后即可建项目）
pnpm exec tsx db/seed-modules.ts   # 示例客户的模块数据
```

`db/seed.ts` 会为每个示例客户创建（或按规范化名复用）同名客户分组，并回填 `customers.customer_group_id`；重复执行不会新增重复分组。需要项目空间时按 `.env.example` 开启 `FEATURE_PROJECT_SPACE=true` 并重启服务。

提交前门禁：

```bash
pnpm test           # Vitest 全量
pnpm check:server   # 服务端类型
pnpm check          # 前端类型（tsc -b）
pnpm build          # tsc + vite build + esbuild（产出 dist/）
```

真实客户端冒烟（需本地 dev 服务与测试账号）：

```bash
FDE_DEV_PASSWORD='<本地账号密码>' node scripts/ui-smoke.mjs --routes=/quotes,/contracts,/ai-middle
```

## 部署

生产发布由运维按明确授权执行：本地通过验收不等于获准上线，**生产只在用户明确要求“部署生产/上线”时改动**。

- 当前生产主机、端口、systemd 单元与发布目录以运维确认的现场为准；仓库内 `deploy/https/` 提供 Caddy + systemd 的参考配置，`项目文档/05-上线与回滚/上线与回滚手册.md` 记录发布与回滚步骤。历史上 `deploy.sh`、`start.sh`、`setup.sh`、`server-install.sh` 指向不同主机/目录，**仅作历史参考，不要直接执行**。
- SQLite 库文件必须放在持久卷或发布目录之外，并纳入备份；不要把数据库当普通文件随发布包整体覆盖（见 `docs/项目协作与质量规则.md` R5）。
- 发布前确认 `DATABASE_PATH`、`APP_SECRET`、`PROJECT_FILE_ROOT` 与功能开关来自目标环境，不用仓库示例值。

### 全新部署与知识索引迁移

知识问答依赖 `knowledge_chunks` / `knowledge_index_meta` / `knowledge_chunks_fts` 三张表。全新库按以下顺序初始化（`migrate-knowledge` 幂等，可重复执行）：

```bash
pnpm db:push                              # 1. 空库按 drizzle schema 建业务表
pnpm exec tsx db/seed.ts                  # 2. 可选：导入内置客户种子数据
pnpm exec tsx db/migrate-knowledge.ts     # 3. 建知识索引表与 trigram FTS（构建后等价于 node dist/migrate-knowledge.js）
pnpm build && pnpm start
```

生产发布包内使用 `DATABASE_PATH=/path/to/fde_training.db node dist/migrate-knowledge.js`。旧库若 `knowledge_chunks_fts` 不是 trigram 分词，迁移会在同一事务内安全重建该派生索引，不改 `knowledge_chunks` 原文；迁移失败时旧索引保持可用。全新部署若未执行该步骤，知识问答页会显示“索引未就绪”提示，不会自动调用模型。

## 环境变量

复制 `.env.example` 为 `.env` 并按需填写；生产环境通过 systemd `EnvironmentFile` 或等价方式注入，密钥不写入仓库与日志。

## 项目结构

```
├── api/                    # 后端 API（routers / services / integrations / queries）
├── contracts/              # 前后端共享契约与 Zod schema
├── db/                     # Drizzle schema、迁移与运维脚本
├── src/                    # 前端（pages / components / hooks / providers）
├── tests/                  # Vitest 单测、集成与 Playwright E2E
├── scripts/                # preflight / ui-smoke / db-guard 等门禁脚本
├── docs/                   # 开发、规范、运维与验收文档
├── deploy/                 # 部署参考配置（Caddy / systemd）
├── 项目文档/               # 方案、实施、验收与上线手册
└── dist/                   # 构建输出（不提交）
```
