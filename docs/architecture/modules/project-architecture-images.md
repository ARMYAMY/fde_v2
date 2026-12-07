# 项目架构图片保存与共享（Issue #183）

项目权限与总入口见[项目模块卡](project.md)。本说明独立保存，避免与在途 PR #181 同时修改公共模块卡。


两类图（system、business）使用独立集合版本；技术栈表格仍按原路径处理。`project.getArchitecture/saveArchitecture/getArchitectureOperation/discardArchitectureDraft` 委托 `api/application/project/architecture.ts`，SQL 位于 `db/repositories/project/architectureRepository.ts`。二进制接口 `/api/project-architecture/:projectId/uploads` 与 `/:projectId/images/:key` 只负责身份、协议与委托；文件操作位于 `api/core/projectArchitectureFiles.ts`，复用 PROJECT_FILE_ROOT 配置。

PNG、JPEG、WebP 需要扩展名/MIME/签名一致，单图10MiB，每类10张。项目架构图片的暂存及历史总量200MiB，磁盘至少保留1GiB。文件在上传后只形成 staged 记录，不创建 sourceDocuments，不推进正式项目。保存时在既有同步事务中发布不可变集合快照、标记正式文件、推进项目版本/更新时间/记忆修订，并写审计与 Outbox；任一失败全部回滚。文件落盘与数据库事务不是同一事务，失败的未发布原件仍受暂存生命周期管理。

集合与 operationId/请求摘要绑定，可核对已经提交但丢响应的结果；同操作重试返回原版本，即使后来已有新发布，也不覆盖新结果。提交前检查文件完整性，事务中再次校验状态和集合版本。项目查看权限允许读取该资源及已发布历史原件，不改变通用资料 canReadRaw 的权限。当前集合移除不删除历史图片；所有发布快照及其原件保留，本单无历史清理入口。

取消将本账号/草稿的未发布暂存标为 discarded，不改变正式集合。暂存24小时失效；下一次上传/取消请求最多回收一条该项目的无正式及历史引用暂存，先事务标记，再移除单个明确文件，失败保留可重试元信息。不会扫描/删除其他附件，不启动全局清理Worker。图片已发布永不进入该回收。文件故障、部分上传、取消、响应丢失、过期集合分别验证。

旧本机图片折叠保留供人工查看，不自动导入；真实项目不以旧缓存伪装读取成功。待提交图片、操作身份和暂存原图在本机保留以恢复编辑；开发浏览器 mock 继续原有模式。导出概览从同一共享图片集合和有权限的图片接口读取，技术栈不在此单改动。

上线前需在副本验证并运行幂等 `migrate-project-architecture`（已登记构建清单）。恢复必须同时包含四张元数据表（含草稿取消状态）、集合版本/发布历史与匹配 PROJECT_FILE_ROOT/architecture 原件，按 size/sha256 校验；仅恢复数据库或只回退 Git 不能恢复文件。回退旧代码保留新表与原件，不能以旧备份覆盖后续写入。本单不执行真实部署、备份恢复或存储清理。

验证入口为 `tests/integration/projectArchitecture.test.ts`、`tests/integration/migrations.test.ts` 和 `tests/e2e/project-architecture.spec.ts`；实际执行结果、基线与候选以 Issue #183 的隔离CI记录为准。

草稿取消状态独立持久化：即使本次仅移除已发布图片、没有新暂存，取消也建立草稿墓碑，迟到的发布请求不能越过取消状态；已发布操作的重试仍只返回其原结果，不撤销或重复发布。
