# AI FDE 客户培训作战台

AI 驱动的 FDE 客户知识库与培训平台，支持团队共享客户数据。

## 项目文档

团队试用反馈、问题认领、AI 辅助修改和 PR 提交流程见[共创指南](CONTRIBUTING.md)。

面向产品、实施和验收的方案文档已统一整理到 [`项目文档`](项目文档/00-文档导航.md)。

- 总体方案：产品说明、工程实施方案和项目模块建设方案
- 安全与基线：安全修复基线和最低回滚要求
- 实施记录：各阶段审计、开发和生产验收记录
- 原型与使用说明：原型体验和测试手册
- 上线与回滚：生产发布与恢复说明

客户资料、发布包、验收截图和一次性工具统一保存在本地 `本地资料` 目录，该目录不会提交到 Git。

## 技术栈

- **前端**: React 19 + TypeScript + Tailwind CSS + shadcn/ui
- **后端**: Hono + tRPC 11 + Drizzle ORM
- **数据库**: MySQL 8.0+

## Railway 一键部署

### 1. 上传到 GitHub

```bash
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

### 2. Railway 部署

1. 打开 [Railway](https://railway.com) 注册/登录
2. 点击 **New Project** → **Empty Project**
3. 点击 **+ New** → **Database** → **MySQL**
4. 等待 MySQL 创建完成
5. 点击 **+ New** → **GitHub Repository**
6. 选择你上传的仓库
7. Railway 会自动检测 `nixpacks.toml` 并构建
8. 在服务 Variables 中添加:
   - `APP_SECRET` = 至少32字节的随机字符串；不要使用仓库示例值或固定团队密码
9. 点击 Deploy

### 3. 数据库初始化

部署完成后，在 Railway 的 **Console** 中运行:

```bash
npm run db:push
```

然后导入初始数据:

```bash
npx tsx db/seed.ts
npx tsx db/seed-modules.ts
```

### 4. 访问应用

部署成功后，在 Service Settings → Domains 中点击 Generate Domain，即可获得访问链接。

## 本地开发

```bash
npm install
npm run dev
```

## 环境变量

复制 `.env.example` 为 `.env` 并填写实际值。

## 项目结构

```
├── api/                    # 后端 API
│   ├── routers/            # tRPC routers
│   ├── queries/            # 数据库连接
│   └── lib/                # 工具函数
├── db/                     # 数据库 schema
│   ├── schema.ts           # 表定义
│   └── seed.ts             # 数据导入
├── src/                    # 前端代码
│   ├── pages/              # 页面组件
│   ├── hooks/              # React hooks
│   └── components/         # UI 组件
├── 项目文档/               # 方案、实施、验收和使用说明
├── 本地资料/               # 客户资料和本地产物，不提交 Git
└── dist/                   # 构建输出
```
