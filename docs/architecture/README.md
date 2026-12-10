# 架构与业务模块导航

拿到 Issue 后，先从[模块地图](module-map.md)找页面、接口、规则、数据和测试，再读相关模块卡：[身份与账号](modules/identity.md)、[项目管理](modules/project.md)。日常 Git／PR 规则统一看[开发流程](../team/GIT_WORKFLOW.md)，环境和发布步骤统一看[运维手册](../../scripts/local-ops/README.md)。

客户与知识包的后续接线，先核对[客户、拜访与材料身份](customer-material-identity.md)及[整理、交接与入档状态](customer-organize-lifecycle.md)（#205/#206 评审稿）。两文分别标明现状和待评审目标，不代表 #209、多批材料或入档链已经实现。

## 当前阶段与启用条件

Issue #112 建立开发基础：长期集成规则、模块地图、双分支 CI 和第一版依赖检查。工程引导见 [PR #113](https://github.com/ARMYAMY/fde_v2/pull/113)，项目读取样板见 [PR #114](https://github.com/ARMYAMY/fde_v2/pull/114)，密码登录样板见 [Issue #115](https://github.com/ARMYAMY/fde_v2/issues/115) 和[身份模块卡](modules/identity.md)，项目基础信息更新样板见 [Issue #118](https://github.com/ARMYAMY/fde_v2/issues/118) 和[项目模块卡](modules/project.md)。A 的密码登录与项目读取已合入 dev-architecture；各项被测提交、CI、评审和合入证据仍以对应 PR／Issue 记录为准。这不表示全仓六层目录已经迁移完成，也不改变 main 发布与服务器操作权限。

规则启用须有 main 引导 PR、main → dev-architecture 回流 PR及对应 CI，完成后由维护者在 Issue #112 登记提交和启用时间。未登记时，按本次 Issue 明确的基线和依赖执行。启用后的普通任务从最新 dev-architecture 建个人任务分支，长期分支不作为多人共写目录。

初始路径盘点来自固定源码 `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`；模块卡随项目读取、密码登录等实际改动更新。日常任务以当前代码和模块卡定位，不固定从这个历史 SHA 开工。

## 六层各做什么

| 层 | 职责 | 当前典型位置与目标 |
| --- | --- | --- |
| 交互层 | 页面、表单、接口、输入校验与错误展示 | 现有 src/pages、components、api/routers、routes；后续按 src/features 与 api/interfaces 整理 |
| 应用层 | 组织查询、规则、事务、审计和事件 | 现有 api/services 与部分 router 聚合；逐用例提取至 api/application |
| 业务层 | 项目权限、状态、金额等纯规则 | 现有 services、contracts 中的纯逻辑；逐项提取至根 domain，供前后端安全复用 |
| 核心技术层 | 令牌、加密、模型协议、解析、限额和取消 | api/lib、integrations 及部分 services；后续按 api/core 整理 |
| 数据层 | 表、迁移、连接、查询与数据访问范围 | db、api/queries、repositories 及部分服务内 schema；先保留兼容结构 |
| 基础设施 | 启动、配置、构建、CI、发布和恢复工具 | api/boot、scripts、deploy、.github 及根配置 |

contracts 保留输入输出契约；测试和文档贯穿六层。简单模块不为整齐强拆六份文件。前后端共享的 domain 仅存纯业务规则，不带 ORM、Node 文件操作、环境密钥或真实网络请求。

数据访问最终按 v3 目标进入 `db/repositories/<业务模块>/`。本批 [Issue #125](https://github.com/ARMYAMY/fde_v2/issues/125) 将项目整理请求迁到 [requestOrganize](../../api/application/project-ai/requestOrganize.ts)，对应 SQL 进入 [db/repositories/project-ai/organizeRepository.ts](../../db/repositories/project-ai/organizeRepository.ts)。原路由保留受保护接口、开关、模型配置和修订检查，再调用应用用例；原生成/确认引擎不随请求迁移。已有 `api/repositories` 和 `api/queries/connection.ts` 暂留兼容位置，后续按模块另批迁移，不把过渡目录改称最终目标；接口物理路径也暂留原 routers/routes。本批既不移动表结构，也不重复实现数据库连接。

依赖方向、存量例外和检查器范围见[依赖规则](dependency-rules.md)。新迁入的规则和接口按已验证的门禁约束；历史问题逐项登记，不按导入数量或“图中不可达”自动判定可删代码。检查器是否已实施、是否通过，以本次提交的实际 CI 结果为准。

## 首轮业务样板

1. A：合成账号登录、项目列表与基础详情读取。保留真实身份链路、服务端授权、分页和必要关联；项目业务只读不代表登录日志、WAL 或结构自愈无写入。
2. B：项目基础信息 update 用例，保持事务、权限、版本冲突、审计和 Outbox；不扩大为全部项目写入迁移。
3. C：A、B 通过后，再验证一条 AI 生成、人工确认与正式记录链路；模型替身的工程验证不冒充真实模型验收。

A 的密码登录编排入口是 [api/application/identity/login.ts](../../api/application/identity/login.ts)，账号状态纯规则是 [domain/identity/login.ts](../../domain/identity/login.ts)。[Issue #135](https://github.com/ARMYAMY/fde_v2/issues/135) 在本提交中将原页面实质迁入 [LoginPage](../../src/features/auth/LoginPage.tsx)、密码procedure迁入 [interfaces/identity](../../api/interfaces/identity/passwordLogin.ts)、SQL迁入 [db身份仓储](../../db/repositories/identity/loginRepository.ts)，令牌和密码算法迁入api/core/security。原路径兼容，协议/错误/Cookie和原编排顺序保持；Cookie、限额、OAuth和生命周期不随本批重构。各阶段实际CI与评审查关联PR，不能将源码迁移或合成密码登录验收当作真实OAuth、集成合入或部署完成。边界详见[身份模块卡](modules/identity.md)。

B 的更新编排是 [updateProject](../../api/application/project/updateProject.ts)，共享访问检查是 [writeAccess](../../api/application/project/writeAccess.ts)，权限规则复用 [domain/project/access.ts](../../domain/project/access.ts)，同步事务及数据写入是 [projectWriteRepository](../../api/repositories/projectWriteRepository.ts)。旧 projectService 仅将 update 兼容重导出，其他函数主体保留；router 只调整 update 的委托。空变更旧版本与原响应快照属于保留的兼容边界，具体行为和测试见[项目模块卡](modules/project.md)，不作为新设计范式。创建、成员、阶段和 AI 仍按原路径开发；最终验证查 Issue #118 关联 PR 的实际 CI。

只读、写入和 AI 阶段各自有 Issue、范围、非作者评审与 CI。暂不纳入首轮不等于取消原产品功能。原页面、接口、数据结构和权限在迁移中保持兼容，不以功能不完整的骨架替换可用基线。

## 成员和 Agent 的使用顺序

[Issue #128](https://github.com/ARMYAMY/fde_v2/issues/128) 将候选生成主体提取为 [extractCandidates](../../api/application/project-ai/extractCandidates.ts) 和 [candidateRepository](../../db/repositories/project-ai/candidateRepository.ts)：旧 Worker 函数保留适配，应用用例组织来源/快照、原提示词、模型与证据过滤，仓储保留原查询及候选/run 的同步保存事务。共享去重键和证据定位仍是一份既有实现，由适配器传入普通函数参数；新用例/仓储不反向导入旧服务，不复制规则或引入框架。生成路径之外的解析/整理/人工确认/摘要主体保持，不能据此宣布全 C 阶段完成。本批完成自检和 CI 后交用户的 PR 评审 Agent；其通过前不合并，实质变更后重新评审。

先读根 AGENTS，按模块地图查上下文，再用 Issue 明确本次允许文件、验收和恢复方式。发现地图与代码不一致时核对当前代码，更新同批文档。公共配置、契约、权限和数据库明确唯一写入协调人；主要维护人与替补检查人由团队指定，不因本文自动授予服务器或合并权限。

正式自动测试与构建在[隔离 CI](../../tests/README.md)进行；本机文档检查不启动应用或导入业务模块。提交、集成、晋级、发布与业务验收分别记录，未运行和未通过明确列出。
