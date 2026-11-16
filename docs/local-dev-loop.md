# 本地开发循环（后端热重启版）

最后更新：2026-11-16。适用：本机 `D:\agent\fde_v2\code`（主工作树）。

## 一句话

日常还是 `pnpm dev`。区别是它现在由 `scripts/dev-watch.mjs` 托管 vite 子进程：**后端文件一改，进程真的换一个新的**（PID 变、模块级状态清零、崩了自动拉起），前端照旧走 vite 自己的 HMR。

## 入口对照

| 命令 | 行为 | 什么时候用 |
| --- | --- | --- |
| `pnpm dev` | 热重启版：托管 vite 子进程，后端改动 → 杀进程重启 | 日常开发（默认） |
| `pnpm dev:plain` | 旧行为：直接跑 `vite`，后端改动只在下一次请求重新 `ssrLoadModule`，PID 不变、模块级状态不清空、无崩溃拉起 | 排查"热重启本身是不是引入的问题"时对照用 |
| `pnpm start` | 生产启动（`NODE_ENV=production node dist/boot.js`），**未改动** | 生产/验证构建产物 |

`pnpm build` 也没动：仍是 `tsc` + `vite build` + esbuild 产出 `dist/`，热重启的东西不会进生产启动。

## 改什么要重启、改什么不用

| 改动位置 | 是否重启 | 说明 |
| --- | --- | --- |
| `api/**`（`api/lib`、`api/routes`、`api/services`、`api/routers`、`api/workers`…） | 重启 | 后端代码，含 Hono 路由 / tRPC router / worker |
| `contracts/**` | 重启 | 前后端共享契约，后端直接引用 |
| `db/**`（schema、迁移、seed 脚本） | 重启 | 迁移源码改动要在新进程里生效 |
| `.env`、`.env.local` | 重启 | 环境变量由 `dotenv/config` 在进程启动时读入，必须重启 |
| `src/**`、`public/**`、`index.html` | **不重启** | 走 vite HMR / Fast Refresh；改入口文件（如 `src/main.tsx`）vite 会整页刷新，但后端进程不动 |
| `*.test.ts(x)` / `*.spec.*`（任意目录） | **不重启** | 测试文件不被 dev server 加载；跑 `pnpm test` 不需要重启 |
| `*.db` / `*.db-wal` / `*.db-shm` | **不重启** | dev 期间 sqlite 持续写入，触发重启会死循环，已被显式忽略 |
| `node_modules/`、`dist/`、`.git/` | 不监听 | 同上，显式忽略 |
| `vite.config.ts`、`package.json` | 不重启 | vite 自己会为配置改动重启 server（同进程）；要彻底清零请 `Ctrl+C` 后重跑 `pnpm dev` |
| `package.json` 的 `devDependencies` + `pnpm install` | **必须手动重启** | 新依赖只有在父进程重新解析模块后才可见；装完 `Ctrl+C` → `pnpm dev` |

## 自动重启的覆盖范围

- 目录：`api/`、`contracts/`、`db/`（递归）
- 单文件：`.env`、`.env.local`
- 需要增减：`DEV_WATCH_DIRS=api,db pnpm dev`（逗号分隔，目录相对仓库根）
- 需要增减监听单文件：`DEV_WATCH_FILES=.env pnpm dev`

## 日志怎么读

每次重启有一组固定行（`[dev-watch HH:MM:SS.mmm]`）：

```
[dev-watch 21:39:04.298] restart #3 triggered by api\__hotrestart-touch.ts -> replacing pid 46328
[dev-watch 21:39:04.299] restart #3: stopping vite pid 46328
[dev-watch 21:39:04.372] vite child started pid=84592 (restart #3 by api\__hotrestart-touch.ts)
[dev-watch 21:39:05.024] listening on http://localhost:3000 (pid 84592, boot 0.7s)
[dev-watch 21:39:05.024] restart #3 OK in 0.7s, new pid 84592
```

- `triggered by <file>`：哪个文件触发了重启
- `restart #N`：第几次重启（本次会话内累加）
- `pid 46328 -> 84592`：旧/新 PID，PID 变了才说明模块级状态真的清零
- `boot 0.7s` / `OK in 0.7s`：新进程起监听耗时；正常 0.6~2.5s（机器繁忙时可能到数秒）
- `coalesced into the next restart`：重启期间又有改动，已被合并，不会叠加进程
- `CRASH: ... - auto respawn`：子进程意外退出，自动拉起（退避 0.5s→1s→2s→4s→5s）
- `FATAL: vite bound port 3001 instead of 3000`：端口被别人占了、vite 换端口 → 直接停下并列出占用者，不会假装健康

## 手动操作

**手动全量重启**：`Ctrl+C` 停掉托管，再 `pnpm dev`。

**停掉托管**（任选）：

```bash
# 1) 前台 Ctrl+C：会自动杀掉子进程并释放端口
# 2) 从别的终端按端口找进程再杀树（只杀这一个，不动其他 node）
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3000 -State Listen | Select-Object -ExpandProperty OwningProcess"
taskkill //PID <上一步的PID> //T //F
```

**端口被占（EADDRINUSE / FATAL port fallback）**：

```bash
# 先看清占用者（不是本项目的进程就别杀）
netstat -ano | grep ":3000"
# 确认是本项目遗留的 vite 后，让托管器自己清：
pnpm dev -- --take-port
```

> `--take-port` 会杀掉当前占用 3000 的进程树。默认（不带该参数）只会清理"命令行指向本仓库 vite"的遗留进程，别的应用不动。

**端口选择**：默认 3000，优先级 `--port 参数` > `DEV_PORT` > `3000`。**不读 `PORT` 环境变量**——本机 shell 里 `PORT` 是宿主应用（Ekko Studio，8748）注入的，继承过来会抢宿主端口。

## 出问题怎么回滚（回到零改动方案）

一行命令（在 `code/` 目录执行）：

```bash
git checkout -- package.json && rm -f scripts/dev-watch.mjs scripts/dev-watch-child-guard.cjs
```

回滚后 `pnpm dev` 就是原来的 `vite`（每请求 `ssrLoadModule`、无进程托管）。`docs/local-dev-loop.md` 可留作说明，也可删。

## 已知问题与修复记录

**2026-11-16 已修复：前端 `.tsx` 转译 500（`Cannot find module '@babel/plugin-proposal-decorators'`）**

- 现象：`pnpm dev` 起来了、`GET /` 返回 200，但浏览器里所有 `.tsx` 模块 500，vite 报
  `Pre-transform error: Cannot find module '@babel/plugin-proposal-decorators'`、
  `Internal server error: ...`，页面白屏/错误叠层。
- 根因：`kimi-plugin-inspect-react`（dev 插件 `vite-plugin-inspect-dom-simple`）用**字符串名**调 babel：
  `parse(code, { configFile: false, presets: ["@babel/preset-env", ...], plugins: [["@babel/plugin-proposal-decorators", ...]] })`。
  babel 解析这些字符串是**按 `process.cwd()`（仓库根）**去找包，而 pnpm 的严格布局只把 `package.json` 里声明的依赖链接到根 `node_modules`；
  该插件虽然在自己的 store 目录里带齐了这些包，但根上没链接 → 解析失败。属于**环境/依赖声明问题**，与是否进程托管无关（`pnpm dev:plain` 同样复现）。
- 修法：把插件实际用到的 babel 包显式声明为 devDependency（`package.json`），由 pnpm 负责链接：
  `@babel/core`、`@babel/plugin-proposal-decorators`、`@babel/preset-env`、`@babel/preset-react`、`@babel/preset-typescript`（均为 7.29.7）。
  注意：不要用手工 symlink 临时补根 `node_modules`，下一次 `pnpm install` 就会清掉、故障复活。
- 复发自检：`curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/src/main.tsx` 必须 200。若又是 500，先 `pnpm install` 再看上面五个包是否在根 `node_modules/@babel/` 里。

## 排查顺序（怀疑热重启有问题时）

1. `pnpm dev:plain` 复现一次：如果旧入口也有同样现象，问题不在托管器。
2. 看日志：`triggered by` 是否对应你改的文件；有没有 `BUG GUARD` / `FATAL` / `CRASH` 行。
3. `netstat -ano | findstr :3000` 确认只有一个监听者，PID 与日志最后一行 `new pid` 一致。
4. 状态是否真清零：临时在 `api/` 里加一个模块级计数器探针，请求两次看到 `1,2`，然后改一个**别的**后端文件——新机制下 PID 会变、计数回到 `1`；旧机制（`dev:plain`）下 PID 不变、计数继续累加。验证完记得删掉探针。
