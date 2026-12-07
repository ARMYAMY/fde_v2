# FDE Workspace 第二批A开发与生产验收报告

> 验收日期：2026-10-10  
> 范围：无AI版项目记忆  
> GitHub：PR #3（底座）与PR #4（界面收口）  
> 最终合并提交：`b5136a8ccd1d9781eb1e7fa638fea7508d11cabd`

## 1. 已上线能力

- 项目资料：文本、外部链接、PDF、DOCX、XLSX、XLS、PNG、JPEG和WEBP。
- 受保护文件保存：随机磁盘路径、SHA-256去重、10MB单文件限制、200MB总额限制、1GB最低可用磁盘保护。
- 统一时间线：项目状态、资料、需求和决策事件。
- 需求：草稿、证据关联、负责人确认、状态流转和不可覆盖修订。
- 决策：草稿、候选方案、证据关联、负责人确认、取消和替代链。
- 项目详情四标签页：概览、时间线、需求与决策、会议与资料。

本批没有接入AI提取、文件正文解析、OCR、WeKnora、搜索、GitHub同步、交付版本或资产中心。

## 2. 自动验证

- 服务端TypeScript检查通过。
- 16个测试文件、45项测试通过。
- Vite前端及Node生产构建通过。
- 新增文件签名测试覆盖PDF、Office、PNG、JPEG、WEBP和伪造扩展名拒绝。
- 全仓库前端严格类型检查仍存在旧页面历史错误，本批新增文件没有新增类型错误。

## 3. 数据库迁移验证

生产数据库一致性备份：

`/root/fde-app-dev/backups/fde_training.db.pre-memory-a74777c`

隔离验证副本：

`/root/fde-app-dev/verify/fde_training-memory-a74777c.db`

`20261010_workspace_memory_v1`在隔离副本连续执行两次，第二次计数保持：

| 表 | 记录数 |
|---|---:|
| source_documents | 0 |
| project_events | 1 |
| requirements | 0 |
| requirement_revisions | 0 |
| decisions | 0 |
| decision_options | 0 |
| evidence_links | 0 |

原项目状态历史只生成一个幂等时间线事件。两次执行均为`quick_check=ok`、外键异常0。

## 4. 隔离副本完整闭环

冒烟程序在隔离副本完成：

```text
项目成员录入会议文本
→ 内部非成员只看到摘要，不能看到正文
→ 创建需求并关联来源
→ 负责人确认需求
→ 创建并确认两条决策
→ 新决策替代旧决策
```

结果：时间线11条、审计10条、Outbox 12条；原文权限边界和决策替代链均通过。

## 5. 生产发布与验收

- 18890最终发布目录：`/root/fde-app-dev/releases/workspace-b5136a8-memory`
- 项目文件目录：`/root/fde-app-dev/project-files`
- `FEATURE_PROJECT_MEMORY_WRITE=true`
- `FEATURE_PROJECT_MEMORY_WORKER=false`
- `FEATURE_PROJECT_MEMORY_SEARCH=false`
- `FEATURE_LEGACY_ASSIGNMENT=false`

演示客户项目录入了一组明确标记为“验收”的非敏感测试数据：

- 资料ID 1：非敏感PDF，55字节。
- 需求ID 1：验证需求证据和负责人确认。
- 决策ID 1：验证决策证据和负责人确认。
- 项目时间线当前包含`source`、`requirement`、`decision`和`project_state`四类事件。

权限验收：

- 普通内部非成员可以看到资料摘要，但看不到原文件名、存储键和正文。
- 普通内部非成员下载原文件返回403。
- 项目负责人下载原文件成功，字节长度与上传文件一致。
- 项目负责人可以确认正式需求和决策。

发布后数据库：`quick_check=ok`、外键异常0；资料1、时间线8、需求1、决策1、相关审计7。

## 6. 端口保护

- 18890：Node新进程正常监听并返回HTTP 200。
- 18891：仍为原Uvicorn进程PID 60401，未停止、未修改、未占用。

## 7. 运维提醒

服务器当前可用磁盘约1.9GB，仍高于1GB上传保护线，但空间偏紧。项目文件试点上限200MB不会突破保护线；后续接入更多真实文件前，应制定磁盘容量和备份保留策略。根据工作区约束，本次没有批量清理任何验证目录或备份。
