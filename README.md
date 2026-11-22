# FDE工作台

面向FDE团队的客户与项目协作工具。

把客户沟通、拜访材料、项目资料和跟进事项集中起来，让成员更容易找到信息、接手工作、推进交付。AI辅助整理和生成草稿，重要内容由人核对确认。

## 目前有哪些能力

| 方向 | 主要内容 |
| --- | --- |
| 客户与拜访 | 客户资料、拜访记录、画像与痛点、关键人、拜访简报和承诺事项 |
| 资料与AI整理 | 录音转写、文字材料生成知识包、项目资料解析、AI建议审核与保存 |
| 项目与协作 | 项目概览、阶段计划、需求台账、任务、风险、进展和交付记录 |
| 信息检索与汇报 | 全局搜索、知识问答、客户周进展和周报 |
| 商务与系统接入 | 报价、合同、团队模型配置，以及GitHub、Agent中台等对接能力 |

以上为当前主分支已有的代码范围。具体环境能使用哪些功能，取决于部署版本、权限、功能开关和外部服务配置；代码合并不代表已经上线验收。

一期继续按已确认原型完善个人视图、团队视图、资料录入与项目协作。原型用于讨论交互，不代表正式功能已经完成。

## 新成员先看什么

| 你想做什么 | 从这里开始 |
| --- | --- |
| 了解产品目标与整体设计 | [项目文档导航](项目文档/00-文档导航.md) |
| 体验模拟原型 | [原型说明](src/prototype/README.md)，本地启动后访问 `/prototype.html` |
| 认领问题、提交PR | [共创指南](https://github.com/ARMYAMY/fde_v2/blob/main/CONTRIBUTING.md) |
| 查找功能对应的代码 | [代码地图](docs/代码地图.md) |
| 了解本地开发方式 | [本地开发说明](https://github.com/ARMYAMY/fde_v2/blob/main/docs/local-dev-loop.md) |
| 了解质量与协作要求 | [项目协作与质量规则](https://github.com/ARMYAMY/fde_v2/blob/main/docs/项目协作与质量规则.md) |
| 了解测试与检查 | [测试说明](tests/README.md) |
| 准备发布或回滚 | [上线与回滚手册](项目文档/05-上线与回滚/上线与回滚手册.md) |

开始开发前，先确认自己使用的分支和对应文档版本。详细文档中的本机路径、账号和服务地址，应替换为自己被分配的开发环境。

## 技术与代码目录

- **前端：**React 19、TypeScript、Vite、Tailwind CSS、shadcn/ui。
- **后端：**Hono、tRPC 11；业务数据通过Drizzle ORM读写。
- **数据库：**SQLite，当前连接使用 `better-sqlite3`。无需按旧说明安装MySQL。
- **验证：**Vitest用于自动测试，Playwright用于浏览器流程验证，GitHub Actions执行自动检查。

| 目录 | 保存什么 | 开发时怎么用 |
| --- | --- | --- |
| `src/pages/` | 完整页面 | 从对应业务页面寻找入口 |
| `src/components/` | 业务组件、基础控件和全站布局 | 业务组件按模块维护；公共控件和布局改动需协调 |
| `src/hooks/`、`src/lib/` | 前端数据、状态和工具逻辑 | 修改前检查哪些页面共同使用 |
| `src/providers/`、`src/config/` | 请求接入、全站状态及配置 | 属于公共能力，注意全站影响 |
| `src/types/`、`contracts/` | 类型及前后端数据约定 | 改字段时同步调用方、校验和测试 |
| `src/data/` | 内置数据 | 先确认数据用途，再替换或新增 |
| `src/prototype/` | 模拟原型 | 用于确认体验，与正式业务入口区分 |
| `api/routers/`、`api/routes/` | 业务接口及文件、AI等HTTP入口 | 按模块修改，保留权限与参数校验 |
| `api/services/`、`api/repositories/` | 业务规则与部分数据访问 | 优先复用已有实现 |
| `api/prompts/`、`api/integrations/` | 部分AI提示词及外部系统对接 | 提示词也可能在业务服务中，修改前搜索调用链 |
| `api/workers/` | 后台任务与独立解析进程 | 关注重试、并发和异常恢复 |
| `api/lib/`、`api/queries/` | 公共工具、模型调用和数据库连接 | 公共底座改动需检查受影响的调用方 |
| `db/` | 表结构、迁移、初始化与备份工具 | 修改时说明数据影响，先在独立库验证 |
| `tests/` | 测试与辅助工具 | 补充和维护本任务对应的验证 |
| `scripts/`、`deploy/` | 开发、检查、构建及部署工具 | 区分本地开发操作与服务器发布 |
| `.github/` | Issue表单、PR模板和自动检查 | 影响全组协作，统一审核 |
| `public/` | 品牌图片等公开静态资源 | 只放适合对外提供的文件 |
| `docs/`、`项目文档/` | 开发说明、设计、方案和验收记录 | 从导航阅读，并随功能更新相关说明 |

`node_modules/`和`dist/`由安装或构建生成，不直接手改。客户原始材料、真实配置、数据库和临时产物不作为普通代码提交；本机材料按项目约定保存在被Git忽略的位置。

## 本地启动

### 1. 获取代码和依赖

准备Git、Node.js 24和pnpm 9.15.9。该pnpm版本与当前CI工具环境一致。

新成员接受私有仓库邀请后执行：

```bash
git clone https://github.com/ARMYAMY/fde_v2.git
cd fde_v2
pnpm install --frozen-lockfile
```

已有工作副本时，先保存自己的修改，再同步代码。日常按仓库锁文件安装依赖，不为解决单个任务随意更换包管理器。

### 2. 配置独立开发环境

在仓库根目录复制 `.env.example` 为 `.env`。Windows PowerShell示例：

```powershell
Copy-Item -LiteralPath .env.example -Destination .env
```

仅首次创建时复制，已有配置不要覆盖。至少核对：

| 配置 | 说明 |
| --- | --- |
| `APP_SECRET` | 登录签名密钥，设置为至少32字节的独立随机值 |
| `DATABASE_PATH` | 应用读取的SQLite文件路径；默认是根目录下的 `fde_training.db` |
| `PROJECT_FILE_ROOT` | 项目上传文件目录，使用自己的开发目录 |
| `FEATURE_*` | 按本次开发需要启用相应功能；复制示例后部分功能默认关闭 |

可用以下命令生成 `APP_SECRET`，将输出填入本地 `.env`，不要提交真实值：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

`.env.example`中的 `DATABASE_URL` 与MySQL注释属于旧说明；当前SQLite应用读取 `DATABASE_PATH`。此外，`drizzle.config.ts`目前固定指向根目录的 `fde_training.db`，修改应用路径不会自动改变数据库工具的目标路径。

### 3. 准备数据库与账号

本地开发使用独立数据库。首次使用前，确认数据库初始化、所需迁移和本地管理员账号。

**只在当前独立副本的全新空库上**，可以用下面的命令按表定义建表：

```bash
pnpm db:push
```

这一步不等于完整环境初始化：管理员账号、知识索引和部分功能仍需单独准备。普通注册账号默认等待审批，不会自动成为管理员。

已有数据的库按迁移说明处理。不要直接运行 `db/seed.ts` 重置数据，该脚本会先删除客户记录，再写入内置数据。

### 4. 启动并检查

```bash
pnpm dev
```

打开终端显示的本地地址，默认端口为3000。确认页面可访问，再用本地测试账号验证自己负责的功能。

AI能力需要管理员配置团队模型服务，外部系统对接也需要各自的授权和连接配置；页面能打开不代表这些服务已经就绪。详见[团队AI配置说明](https://github.com/ARMYAMY/fde_v2/blob/main/docs/ai-service-settings.md)。

## 怎样提交第一份PR

1. 找到或建立对应[Issue](https://github.com/ARMYAMY/fde_v2/issues)，写清范围、验收条件和负责人。
2. 从最新 `main` 建任务分支，例如 `codex/issue-92-industry-validation`。
3. 修改相关代码并验证；涉及公共能力或其他成员正在改的文件，先协调。
4. 提交PR，关联Issue，说明修改前后行为、实际检查结果和待验证事项。
5. 由其他成员检查后合并，再按计划部署测试环境并验收。

PR是代码合并申请。一份PR围绕一个可验证的改动，页面、接口与相关测试可以一起提交；无关重构另开。

AI可以辅助开发，提交者仍需理解关键改动并核对结果。只提交本任务文件，不覆盖其他成员的在途修改。

完整解决可用 `Fixes #编号` 或 `Closes #编号`；如果仍需跟进发布验收，用 `Refs #编号` 并写清剩余工作。具体流程见[共创指南](https://github.com/ARMYAMY/fde_v2/blob/main/CONTRIBUTING.md)。

## 测试与发布

按改动范围选择检查，并在PR记录实际结果：

| 命令 | 用途 |
| --- | --- |
| `pnpm check:server` | 服务端类型检查 |
| `pnpm check:tests` | 测试代码类型检查 |
| `pnpm test:foundation` | 基础与集成回归 |
| `pnpm test:e2e` | 浏览器流程，需要对应测试环境 |
| `pnpm build` | 构建前后端产物 |

GitHub Actions会在面向 `main` 的PR中执行自动检查，具体范围见[工作流](https://github.com/ARMYAMY/fde_v2/blob/main/.github/workflows/test-foundation.yml)。自动检查通过、代码合并和生产发布是不同步骤。

日常在独立环境开发，每周集中安排测试环境验证；生产发布由指定维护人按[上线与回滚手册](项目文档/05-上线与回滚/上线与回滚手册.md)执行，记录版本、备份和复验结果。
