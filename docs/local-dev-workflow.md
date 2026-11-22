# 本地开发闭环（Windows / Linux 通用）

本文件说明「本地改代码 → 本地跑 dev → 本地跑测试与构建 → 以 PR 提回主分支」的标准流程。
目标是把日常迭代从「SSH 到服务器改代码」搬到本地工作副本，减少往返，同时保证生产环境只由运维发布。

> 与 `docs/local-dev-loop.md`（后端热重启版）的分工：本文是环境搭建与提交流程的通用说明，
> dev-watch 托管器的机制、日志与回滚见那一篇；文中的文件数/用例数是写作时基线，以当前 `pnpm test` 输出为准。

## 1. 准备

```bash
# Node 需要 24.x（与生产 node 版本一致），pnpm 12.x（lockfile 为 pnpm v9 格式）
node -v      # v24.x
pnpm -v      # 12.x

# 克隆（示例：SSH 别名 server 指向团队仓库主机；GitHub 侧为 origin）
git clone ssh://<user>@<host>:<port>/<repo-path> fde_v2
cd fde_v2
pnpm install --frozen-lockfile
```

Windows 上 `pnpm install` 需要 `pnpm-workspace.yaml` 的 `allowBuilds` 覆盖 `esbuild`；
若分支上仍缺失该项，pnpm 会以 `ERR_PNPM_IGNORED_BUILDS` 退出 1（依赖实际已装好）。
补齐方式是在 `allowBuilds` 下加 `esbuild: true`（仓库 HA 分支已包含该配置）。

原生依赖（`better-sqlite3`、`@napi-rs/canvas`）在 Windows x64 与 Linux arm64 上均有预编译包，
Node 24 下直接可用；切换 Node 大版本后若加载失败，执行 `pnpm rebuild better-sqlite3`。

## 2. 本地数据库（仅本地）

```bash
# ⚠️ 只对“全新空库”执行一次；已有库不要执行。
# drizzle-kit 按 db/schema.ts 对比数据库，会把运行时迁移建的 openjiuwen_* / schema_migrations
# 等表当成“多余表”删除（--force 会跳过确认），导致 AI 中台配置与审计不可恢复。
pnpm exec drizzle-kit push --force     # 空库首次建基础表，产出 ./fde_training.db
```

- 已有库升级直接启动应用即可：`openjiuwen_*` 等业务表由运行时幂等迁移补齐，不依赖 push。

- 数据库文件是 `./fde_training.db`（已被 `.gitignore` 忽略），**不要**指向生产库。
- 首次使用需要一个可登录账号：页面 `/#/login` 可自助注册，注册后账号为 `pending`，
  本地开发可直接改本地库改为 `approved`：
  `node -e "const S=require('better-sqlite3');new S('fde_training.db').prepare(\"update users set status='approved',role='admin' where username='<your-name>'\").run()"`
- `.env` 只需 `APP_SECRET`（≥32 字节随机值），可从 `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` 生成；
  `.env` 同样被忽略，不要提交。

## 3. 起 dev 服务（热更新）

```bash
pnpm dev            # vite + @hono/vite-dev-server，前端与 API 同一端口
# http://localhost:3000/       落地页
# http://localhost:3000/#/login 登录
```

- 端口 3000（`vite.config.ts` 的 `server.port`），与生产服务端口相同 → 本地不要同时连生产端口转发。
- 改 `src/**` 或 `api/**` 保存即生效，终端会打印 `hmr update /src/...`；改 `api/**` 由 dev server 重新懒加载。
- `api/boot.ts` 的 `devServer({ entry: "api/boot.ts" })` 在 dev 模式下同时挂载 tRPC `/api/trpc`，
  所以本地可以登录、读库、走接口，不需要另起后端。

## 4. 测试与构建（提交前）

```bash
pnpm test           # vitest run，基线 118 files / 1130 tests 全绿（2026-11-22 实测）
pnpm check:server   # 服务端类型，应为 0 error
pnpm check          # 客户端 tsc -b
pnpm check:tests    # 测试代码类型，应为 0 error
pnpm build          # tsc + vite build + esbuild 打包 dist/（约 20 秒）
```

历史预存在问题（2026-11-22 已修复，仅留作排障参考）：

- `pnpm check:tests` 曾报约 70 个 `TS17004 / TS6142`（`tsconfig.tests.json` 未设 `--jsx`）；当前配置已补齐，实测 0 error；
- 若 `pnpm check` 在某个基线上有既有错误，先在该基线上跑一次记录数量，再对比你的分支。

## 5. 提回主分支（PR）

```bash
git switch -c feat/<topic> origin/main     # 或以当前开发基线分支为准
# 改代码 → pnpm test / pnpm build
git add <文件>            # 只加自己的文件，禁止 git add -A
git commit -m "feat: ..."
git push -u origin feat/<topic>
gh pr create --base main --head feat/<topic> --title "..." --body "..."
```

- `origin` 是 GitHub 仓库；PR 是唯一的合入路径，**本地不做合入**。
- 合并、发布、重启服务由运维执行；本地只负责「代码 + 测试 + 构建」。
- 需要并行做多件事时，用 `git worktree add` 建独立工作树，避免互相污染。

## 6. 边界（必读）

- 本地阶段**不**部署、**不**重启生产服务、**不**覆盖生产 `dist/`、**不**清他人未提交改动。
- 不把生产库、生产 `.env`、客户原始资料拷到本地；本地库用 `drizzle-kit push` 生成的空库 + 自建账号。
- 需要复现线上问题时，只读核对（SQL / 日志），不为复现而改生产数据。
