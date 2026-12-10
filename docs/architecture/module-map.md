# 业务模块地图

本表按业务归属定位代码，六层说明“职责放哪”，本表说明“一个任务去哪里找”。路径来自固定 main `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`；它是证据锚点，日常基线按[开发流程](../team/GIT_WORKFLOW.md)获取最新 dev-architecture。

先看[身份卡](modules/identity.md)和[项目卡](modules/project.md)。其余模块卡随实际迁移补齐，不一次创建空文档。模块主要维护人、替补检查人与公共配置复核人均待团队指定，未填入前不要虚构已认领。

| 模块 | 优先阅读的现有路径 | 已有验证入口（本轮未运行） |
| --- | --- | --- |
| M01 登录、会话、注册审批与账号管理 | [features/auth/LoginPage](../../src/features/auth/LoginPage.tsx)、[原页面兼容入口](../../src/pages/Login.tsx)、[密码登录接口](../../api/interfaces/identity/passwordLogin.ts)、[api/context.ts](../../api/context.ts)；应用/规则/db/core及保留边界见[身份卡](modules/identity.md) | [tests/integration/authHttp.test.ts](../../tests/integration/authHttp.test.ts)、[api/services/authToken.test.ts](../../api/services/authToken.test.ts) |
| M02 基础 UI、提示、确认框与导航外壳 | [src/components/ui](../../src/components/ui) | [tests/adminRoute.test.tsx](../../tests/adminRoute.test.tsx)、[tests/staffNavigation.test.tsx](../../tests/staffNavigation.test.tsx) |
| M03 项目列表、详情与可见范围 | [项目列表](../../src/pages/ProjectList.tsx)、[项目详情与六个页签](../../src/pages/ProjectOverview.tsx)、[融合版页面组件](../../src/components/project/fusion)、[项目接口](../../api/routers/project.ts) | [api/services/projectPolicy.test.ts](../../api/services/projectPolicy.test.ts)、[tests/e2e/projects.spec.ts](../../tests/e2e/projects.spec.ts) |
| M04 项目创建、成员、阶段、状态与审计 | [api/services/projectService.ts](../../api/services/projectService.ts)、[contracts/project.ts](../../contracts/project.ts) | [api/services/projectPolicy.test.ts](../../api/services/projectPolicy.test.ts)、[tests/e2e/project-create.spec.ts](../../tests/e2e/project-create.spec.ts) |
| M05 客户、客户组、阶段与利益相关人 | [src/pages/CustomerList.tsx](../../src/pages/CustomerList.tsx)、[api/routers/customer.ts](../../api/routers/customer.ts) | [api/routers/customerAccess.test.ts](../../api/routers/customerAccess.test.ts)、[tests/customerNavigation.test.tsx](../../tests/customerNavigation.test.tsx) |
| M06 项目资料、附件、原文、提取与搜索 | [src/components/project/ProjectMemoryPanel.tsx](../../src/components/project/ProjectMemoryPanel.tsx)、[api/routers/projectMemory.ts](../../api/routers/projectMemory.ts)、[contracts/documentParsing.ts](../../contracts/documentParsing.ts) | [api/routes/projectFiles.test.ts](../../api/routes/projectFiles.test.ts)、[tests/integration/documentFailure.test.ts](../../tests/integration/documentFailure.test.ts) |
| M07 项目 AI 整理、候选审核与人工确认 | [src/components/project/ProjectAiInbox.tsx](../../src/components/project/ProjectAiInbox.tsx)、[api/routers/projectMemoryAiProcedures.ts](../../api/routers/projectMemoryAiProcedures.ts)；分析请求见 [requestAnalysis](../../api/application/project-ai/requestAnalysis.ts) 与 [原数据访问](../../api/repositories/projectAiAnalysisRepository.ts)；项目整理主入口见 [requestOrganize](../../api/application/project-ai/requestOrganize.ts) 与 [目标 db 仓储](../../db/repositories/project-ai/organizeRepository.ts)。候选由 [extractCandidates](../../api/application/project-ai/extractCandidates.ts) 生成，[candidateRules](../../domain/project-ai/candidateRules.ts) 处理证据及去重材料，[candidateDedupeKey](../../api/core/project-ai/candidateDedupeKey.ts) 计算哈希。单条和批量确认从 [reviewCandidates](../../api/application/project-ai/reviewCandidates.ts) 进入，由 [reviewRepository](../../db/repositories/project-ai/reviewRepository.ts) 管理同步事务。 | [api/services/projectMemoryAi.test.ts](../../api/services/projectMemoryAi.test.ts)、[api/services/projectAiWorkflow.test.ts](../../api/services/projectAiWorkflow.test.ts)、[后端贯通链路](../../tests/integration/projectAiPipeline.test.ts)；范围与未验证项见[项目卡](modules/project.md) |
| M08 需求、决策、计划、风险、进展与交付 | [src/components/project/ProjectPlanPanel.tsx](../../src/components/project/ProjectPlanPanel.tsx)、[api/routers/requirement.ts](../../api/routers/requirement.ts) | [api/services/projectPlan.test.ts](../../api/services/projectPlan.test.ts)、[api/services/projectTimelineDigest.test.ts](../../api/services/projectTimelineDigest.test.ts) |
| M09 报价计算、税率、价格簿与金额 | [src/components/quote/BuilderPanel.tsx](../../src/components/quote/BuilderPanel.tsx)、[contracts/money.ts](../../contracts/money.ts) | [contracts/money.test.ts](../../contracts/money.test.ts)、[contracts/builder.test.ts](../../contracts/builder.test.ts) |
| M10 报价创建、编辑、识别、AI 建议和任务恢复 | [src/pages/QuoteBuilder.tsx](../../src/pages/QuoteBuilder.tsx)、[api/routers/quote.ts](../../api/routers/quote.ts) | [api/services/quoteService.test.ts](../../api/services/quoteService.test.ts)、[api/services/quoteAccessPolicy.test.ts](../../api/services/quoteAccessPolicy.test.ts) |
| M11 报价确认、合同、文档导出与对外发送 | [src/pages/QuoteConfirmation.tsx](../../src/pages/QuoteConfirmation.tsx)、[api/services/quoteConfirmationService.ts](../../api/services/quoteConfirmationService.ts) | [api/services/quoteContractService.test.ts](../../api/services/quoteContractService.test.ts)、[api/services/quoteConfirmationGate.test.ts](../../api/services/quoteConfirmationGate.test.ts) |
| M12 知识包生成、转写、拜访分析和人工确认 | [src/pages/ProcessRecording.tsx](../../src/pages/ProcessRecording.tsx)、[api/routes/ai.ts](../../api/routes/ai.ts) | [tests/processRecordingRecovery.test.tsx](../../tests/processRecordingRecovery.test.tsx)、[tests/processRecordingTranscribeCancel.test.tsx](../../tests/processRecordingTranscribeCancel.test.tsx) |
| M13 知识检索、问答与客户范围 | [src/pages/GlobalSearch.tsx](../../src/pages/GlobalSearch.tsx)、[api/routers/knowledgeBase.ts](../../api/routers/knowledgeBase.ts) | [api/services/knowledgePolicy.test.ts](../../api/services/knowledgePolicy.test.ts)、[api/services/knowledgeCustomerScope.test.ts](../../api/services/knowledgeCustomerScope.test.ts) |
| M14 AI 配置、供应商调用与调用资源控制 | [src/components/settings/SenseTimeSettingsCard.tsx](../../src/components/settings/SenseTimeSettingsCard.tsx)、[api/services/aiServiceConfig.ts](../../api/services/aiServiceConfig.ts) | [api/services/aiEndpointsChain.test.ts](../../api/services/aiEndpointsChain.test.ts)、[api/lib/llmFailures.test.ts](../../api/lib/llmFailures.test.ts) |
| M15 AI 中台智能体、工作流、数据目录和知识同步 | [src/pages/AiMiddle.tsx](../../src/pages/AiMiddle.tsx)、[api/routers/openjiuwen.ts](../../api/routers/openjiuwen.ts) | [api/integrations/openjiuwen.test.ts](../../api/integrations/openjiuwen.test.ts)、[api/services/openjiuwenKbSync.test.ts](../../api/services/openjiuwenKbSync.test.ts) |
| M16 GitHub 项目同步、Agent 接口和外部资产入口 | [src/components/project/ProjectGithubPanel.tsx](../../src/components/project/ProjectGithubPanel.tsx)、[api/routers/githubIntegration.ts](../../api/routers/githubIntegration.ts) | [api/integrations/github.test.ts](../../api/integrations/github.test.ts)、[api/routes/mcp.test.ts](../../api/routes/mcp.test.ts) |
| M17 周报、待办、里程碑、看板和拜访简报 | [src/pages/WeeklyReport.tsx](../../src/pages/WeeklyReport.tsx)、[api/routers/weeklyReport.ts](../../api/routers/weeklyReport.ts) | [api/routers/weeklyReport.test.ts](../../api/routers/weeklyReport.test.ts)、[tests/weeklyReportPrint.test.tsx](../../tests/weeklyReportPrint.test.tsx) |
| M18 人员资源库、FAQ、话术和场景 | [src/pages/StaffList.tsx](../../src/pages/StaffList.tsx)、[api/routers/staff.ts](../../api/routers/staff.ts) | [api/routers/staffAccess.test.ts](../../api/routers/staffAccess.test.ts)、[tests/faqRiskFilter.test.tsx](../../tests/faqRiskFilter.test.tsx) |
| M19 数据库、附件恢复、队列、Outbox 与运行配置 | [api/queries/connection.ts](../../api/queries/connection.ts)、[db/schema.ts](../../db/schema.ts) | [api/queries/connection.test.ts](../../api/queries/connection.test.ts)、[tests/integration/migrations.test.ts](../../tests/integration/migrations.test.ts) |
| M20 CI、构建、测试与发布工具 | [.github/workflows/test-foundation.yml](../../.github/workflows/test-foundation.yml)、[scripts/ci/build-release.mjs](../../scripts/ci/build-release.mjs) | [tests/unit/frontendTypePolicy.test.ts](../../tests/unit/frontendTypePolicy.test.ts)、[tests/unit/environment.test.ts](../../tests/unit/environment.test.ts) |
| M21 原型、设计素材、内置资料和旧部署入口 | [src/prototype/README.md](../../src/prototype/README.md) | 先确认用途和调用，不预先标记可删 |

## 公共影响与维护规则

#222 的拜访历史分析从 [history router](../../api/routers/visitAnalysisHistory.ts) 进入 [历史读取用例](../../api/application/customer/visitAnalysisHistory.ts)，复用原文权限后读取 [快照仓储](../../db/repositories/customer/visitAnalysisHistory.ts)。[候选与引文规则](../../domain/customer/visitAnalysisHistory.ts) 保留结果内候选 ID、四类候选及原版 UTF-16 引文定位；[旧 service](../../api/services/visitAnalysisHistory.ts) 兼容现有分析引擎与路由。生成快照与人工修订总结分开，缺少材料来源的旧分析不伪造版本；缺表列表为空、单条读取为 NOT_FOUND。回归见 [纯规则](../../tests/unit/visitAnalysisHistory.test.ts) 和 [历史分析集成](../../tests/integration/visitAnalysisHistory.test.ts)。材料/任务绑定、结果保存事务仍待 #209 串行接线，共享初始化由主控整合；这段迁移不表示正式页面已贯通或当前组合 CI 已通过。

身份与账号、项目、客户、资料／AI、报价／合同、知识、外部平台及运行底座是常见任务归属。一个模块可以跨页面、接口、应用、规则、契约、数据和测试；不能只改页面而忽略权限或关联表。

| 改动区域 | 需要一并核对 |
| --- | --- |
| 身份与权限 | context、middleware、SQL 访问范围、纯规则、允许与拒绝角色 |
| 项目和客户 | 客户组、用户、阶段、成员、计划、资料和任务关联 |
| 业务写入 | 事务、version、审计、事件、Outbox、重复／并发与部分成功 |
| 模型与外部平台 | 真实调用开关、超时、取消、人工确认、审计、费用与幂等 |
| 文件和解析 | 上传下载权限、不可变原件、解析子进程路径、数据与附件联合恢复 |
| 公共构建和运行 | 类型 include／别名、测试、打包枚举、Worker、环境配置和发布清单 |

变更入口、接口、数据范围或依赖时，同批更新本表与相关模块卡。模块卡记录现有／目标路径及状态、公开能力、数据范围、调用方、允许依赖、测试、检查人和最近核对提交；不得把待迁入路径写成已经可用。

规则和算法只维护一份权威实现，兼容入口只重导出，并登记调用方、负责人和清理条件。测试分散在 api、contracts、db 和 tests 是现有组织方式，不能把共址测试当成冗余业务代码删除。

当前 UI、原型和内置客户资料要分开判断：原型是模拟参考；内置资料仍被部分正式代码和构建引用。历史部署与初始化脚本先核对实际用途，本文不授权删除、执行或替换它们。
