# AI FDE 客户培训作战台

AI 驱动的 FDE 客户知识库与培训平台，支持团队共享客户数据。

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
└── dist/                   # 构建输出
```
