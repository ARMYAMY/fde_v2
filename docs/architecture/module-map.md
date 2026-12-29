# 业务模块地图

本表按业务归属定位代码，六层说明“职责放哪”，本表说明“一个任务去哪里找”。路径来自固定 main `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`；它是证据锚点，日常基线按[开发流程](../team/GIT_WORKFLOW.md)获取最新 dev-architecture。

先看[身份卡](modules/identity.md)和[项目卡](modules/project.md)。其余模块卡随实际迁移补齐，不一次创建空文档。模块主要维护人、替补检查人与公共配置复核人均待团队指定，未填入前不要虚构已认领。

| 模块 | 优先阅读的现有路径 | 已有验证入口（本轮未运行） |
| --- | --- | --- |
| M01 登录、会话、注册审批与账号管理 | [features/auth/LoginPage](../../src/features/auth/LoginPage.tsx)、[原页面兼容入口](../../src/pages/Login.tsx)、[密码登录接口](../../api/interfaces/identity/passwordLogin.ts)、[api/context.ts](../../api/context.ts)；应用/规则/db/core及保留边界见[身份卡](modules/identity.md) | [tests/integration/authHttp.test.ts](../../tests/integration/authHttp.test.ts)、[api/services/authToken.test.ts](../../api/services/authToken.test.ts) |
| M01 管理员查看及代办 | [入口](../../src/pages/AccessCenter.tsx)、[授权检查](../../api/interfaces/access/search.ts)、[代办规则](../../api/application/access/decide.ts)、[处理人及被代表人](../../db/repositories/access/decision.ts) | [跨负责人代办](../../api/routers/accessSearch.test.ts)、[三账号流程](../../tests/e2e/access-center.spec.ts) |
| M01 信息中心与访问申请 | [头像](../../src/components/layout/AppShell.tsx)、[信息中心](../../src/pages/AccessCenter.tsx)、[发起申请](../../src/components/AccessApplication.tsx)、[项目入口](../../src/pages/ProjectOverview.tsx) | [跨账号申请与处理](../../tests/e2e/access-center.spec.ts) |
| M01 个人访问申请和审批记录 | [分页契约](../../contracts/accessInbox.ts)、[列表和计数](../../api/application/access/inbox.ts)、[个人范围](../../db/repositories/access/inbox.ts)、[实时归属](../../db/repositories/access/targets.ts) | [分权与交接](../../api/routers/accessSearch.test.ts) |
| M01 访问审批与只读授权 | [审批参数](../../contracts/accessDecision.ts)、[审批用例](../../api/application/access/decide.ts)、[决定事务](../../db/repositories/access/decision.ts)、[只读范围](../../db/repositories/access/grants.ts)、[项目与报价合同](../../api/repositories/accessScope.ts) | [并发、交接、对象隔离与只读](../../api/routers/accessSearch.test.ts) |
| M01 访问申请提交 | [提交契约](../../contracts/accessSubmission.ts)、[重新判权](../../api/application/access/submit.ts)、[待审事务](../../db/repositories/access/submission.ts) | [提交与重试](../../api/routers/accessSearch.test.ts) |
| M01 客户与项目访问申请搜索 | [接口](../../api/interfaces/access/search.ts)、[输入契约](../../contracts/accessSearch.ts)、[申请对象查询](../../api/application/access/search.ts)、[项目发现规则](../../domain/access/projectDiscovery.ts)、[查询仓储](../../db/repositories/access/search.ts) | [目录字段、分页及保密资格](../../api/routers/accessSearch.test.ts) |
| M02 基础 UI、提示、确认框与导航外壳 | [src/components/ui](../../src/components/ui) | [tests/adminRoute.test.tsx](../../tests/adminRoute.test.tsx)、[tests/staffNavigation.test.tsx](../../tests/staffNavigation.test.tsx) |
| M03 项目列表、详情与可见范围 | [项目列表](../../src/pages/ProjectList.tsx)、[项目详情与六个页签](../../src/pages/ProjectOverview.tsx)、[融合版页面组件](../../src/components/project/fusion)、[项目接口](../../api/routers/project.ts) | [api/services/projectPolicy.test.ts](../../api/services/projectPolicy.test.ts)、[tests/e2e/projects.spec.ts](../../tests/e2e/projects.spec.ts) |
| M03 项目导出清单 | [弹窗](../../src/components/project/fusion/ProjectExport.tsx)、[选择契约](../../contracts/projectExport.ts)、[授权快照](../../api/application/project/exportInventory.ts)、[读取仓储](../../db/repositories/project/exportInventory.ts) | [HTTP 与数据库](../../tests/integration/exportInventory.test.ts)、[双账号预览](../../tests/e2e/export-inventory.spec.ts) |
| M04 项目创建、成员、阶段、状态与审计 | [api/services/projectService.ts](../../api/services/projectService.ts)、[contracts/project.ts](../../contracts/project.ts) | [api/services/projectPolicy.test.ts](../../api/services/projectPolicy.test.ts)、[tests/e2e/project-create.spec.ts](../../tests/e2e/project-create.spec.ts) |
| M05 客户主档与子项写入 | [实际归属查询](../../db/repositories/customer/writeScope.ts)、[子项写守卫](../../api/services/customerPolicy.ts)、[子项](../../api/routers/modules.ts)、[汇总入口](../../api/routers/aggregate.ts) | [移交、拒绝跨客户写入](../../api/routers/customerAccess.test.ts) |
| M05 客户唯一负责人 | [主档移交](../../src/components/customer/CustomerOwnerDialog.tsx)、[输入约束](../../contracts/customerOwner.ts)、[接口](../../api/routers/customerGroup.ts)、[移交用例](../../api/application/customer/transferOwner.ts)、[授权规则](../../domain/customer/masterAccess.ts)、[事务与审计](../../db/repositories/customer/owner.ts) | [权限与并发](../../api/routers/customerGroup.test.ts)、[双账号交接](../../tests/e2e/customer-master.spec.ts) |
| M05 客户、客户组、阶段与利益相关人 | [src/pages/CustomerList.tsx](../../src/pages/CustomerList.tsx)、[api/routers/customer.ts](../../api/routers/customer.ts)、[主档读取用例](../../api/application/customer/masterRead.ts)、[权限规则](../../domain/customer/masterAccess.ts)、[读取仓储](../../db/repositories/customer/masterRead.ts) | [api/routers/customerAccess.test.ts](../../api/routers/customerAccess.test.ts)、[tests/customerNavigation.test.tsx](../../tests/customerNavigation.test.tsx) |
| M06 项目资料、附件、原文、提取与搜索 | [资料库预览](../../src/features/project/library/LibraryPreview.tsx)、 [单文件上传](../../api/application/project/libraryUpload.ts)、 [src/components/project/ProjectMemoryPanel.tsx](../../src/components/project/ProjectMemoryPanel.tsx)、[api/routers/projectMemory.ts](../../api/routers/projectMemory.ts)、[contracts/documentParsing.ts](../../contracts/documentParsing.ts) | [api/routes/projectFiles.test.ts](../../api/routes/projectFiles.test.ts)、[tests/integration/documentFailure.test.ts](../../tests/integration/documentFailure.test.ts) |
| M07 项目 AI 整理、候选审核与人工确认 | [src/components/project/ProjectAiInbox.tsx](../../src/components/project/ProjectAiInbox.tsx)、[api/routers/projectMemoryAiProcedures.ts](../../api/routers/projectMemoryAiProcedures.ts)；分析请求见 [requestAnalysis](../../api/application/project-ai/requestAnalysis.ts) 与 [原数据访问](../../api/repositories/projectAiAnalysisRepository.ts)；项目整理主入口见 [requestOrganize](../../api/application/project-ai/requestOrganize.ts) 与 [目标 db 仓储](../../db/repositories/project-ai/organizeRepository.ts)。候选由 [extractCandidates](../../api/application/project-ai/extractCandidates.ts) 生成，[candidateRules](../../domain/project-ai/candidateRules.ts) 处理证据及去重材料，[candidateDedupeKey](../../api/core/project-ai/candidateDedupeKey.ts) 计算哈希。单条和批量确认从 [reviewCandidates](../../api/application/project-ai/reviewCandidates.ts) 进入，由 [reviewRepository](../../db/repositories/project-ai/reviewRepository.ts) 管理同步事务。 | [api/services/projectMemoryAi.test.ts](../../api/services/projectMemoryAi.test.ts)、[api/services/projectAiWorkflow.test.ts](../../api/services/projectAiWorkflow.test.ts)、[后端贯通链路](../../tests/integration/projectAiPipeline.test.ts)；范围与未验证项见[项目卡](modules/project.md) |
| M08 需求、决策、计划、风险、进展与交付 | [风险编辑与回执](../../api/application/project/riskOperations.ts)（#253）、[需求接口](../../api/routers/requirement.ts)、[手动需求用例](../../api/application/project/requirements.ts)与[需求仓储](../../db/repositories/project/requirements.ts)（#321）、[任务归属与回执](../../api/application/project/taskRequirements.ts)（#213）、[需求阶段与计划分组](../../src/components/project/fusion/PlanModel.ts)、[计划面板](../../src/components/project/ProjectPlanPanel.tsx) | [需求阶段跨成员同步](../../tests/e2e/requirement-stage.spec.ts)、[计划规则](../../api/services/projectPlan.test.ts)、[时间线摘要](../../api/services/projectTimelineDigest.test.ts) |
| M09 报价计算、税率、价格簿与金额 | [src/components/quote/BuilderPanel.tsx](../../src/components/quote/BuilderPanel.tsx)、[contracts/money.ts](../../contracts/money.ts) | [contracts/money.test.ts](../../contracts/money.test.ts)、[contracts/builder.test.ts](../../contracts/builder.test.ts) |
| M10 报价创建、编辑、识别、AI 建议和任务恢复 | [src/pages/QuoteBuilder.tsx](../../src/pages/QuoteBuilder.tsx)、[api/routers/quote.ts](../../api/routers/quote.ts) | [api/services/quoteService.test.ts](../../api/services/quoteService.test.ts)、[api/services/quoteAccessPolicy.test.ts](../../api/services/quoteAccessPolicy.test.ts) |
| M11 报价确认、合同、文档导出与对外发送 | [src/pages/QuoteConfirmation.tsx](../../src/pages/QuoteConfirmation.tsx)、[api/services/quoteConfirmationService.ts](../../api/services/quoteConfirmationService.ts) | [api/services/quoteContractService.test.ts](../../api/services/quoteContractService.test.ts)、[api/services/quoteConfirmationGate.test.ts](../../api/services/quoteConfirmationGate.test.ts) |
| M12 知识包生成、转写、拜访分析和人工确认 | [录音处理](../../src/pages/ProcessRecording.tsx)、[AI 接口](../../api/routes/ai.ts)、[拜访资料登记](../../api/services/visitMaterials.ts)与[版本存储](../../db/repositories/customer/visitMaterials.ts)；#209 [固定材料、补录与核对用例](../../api/application/customer/visitMaterialOrganization.ts)、[任务及核对事务仓储](../../db/repositories/customer/visitMaterialRuns.ts)、[技术摘要](../../api/core/customer/materialIdentity.ts)、[客户页入口](../../src/components/customer/VisitMaterialBatches.tsx) | [生成恢复](../../tests/processRecordingRecovery.test.tsx)、[转写取消](../../tests/processRecordingTranscribeCancel.test.tsx)、[材料登记与跨浏览器回读](../../tests/e2e/visit-materials.spec.ts)、[固定材料与核对集成测试](../../tests/integration/visitMaterialOrganization.test.ts)、[客户入口浏览器测试](../../tests/e2e/resume-visit-materials.spec.ts)；[候选档案比对接入](modules/customer-profile-comparison.md)及[规则回归](../../domain/customer/compareProfileCandidates.test.ts)；#209 页面宿主及共享升级由主控组合验证，核对原结果不等于累计入档 |
| M05/M12 固定分析承诺采用与累计回读（#352） | [正式核对入口](../../src/components/knowledge-pack/ExistingVisitRecording.tsx)、[采用应用编排](../../api/application/customer/commitmentAcceptance.ts)、[槽位与来源纯规则](../../domain/customer/commitmentAcceptance.ts)、[同步采用仓储](../../db/repositories/customer/commitmentAcceptance.ts)、[共享详情更新](../../api/application/customer/actionItemDetails.ts)、[授权累计读取](../../api/application/customer/commitmentArchiveRead.ts)、[累计区与来源弹窗](../../src/features/customer/CustomerCommitmentArchive.tsx) | [真实 HTTP/SQLite 采用与恢复](../../tests/integration/commitmentAcceptance.test.ts)、[累计与逐源权限](../../tests/integration/customerCommitmentArchiveRead.test.ts)、[纯规则](../../tests/unit/commitmentAcceptance.test.ts)、[组件与撤权缓存](../../tests/customerCommitmentArchive.test.tsx)、[四档正式流程](../../tests/e2e/material-workflow.spec.ts)。实际通过状态绑定本单 PR 当前候选 |
| M13 知识检索、问答与客户范围 | [src/pages/GlobalSearch.tsx](../../src/pages/GlobalSearch.tsx)、[api/routers/knowledgeBase.ts](../../api/routers/knowledgeBase.ts) | [api/services/knowledgePolicy.test.ts](../../api/services/knowledgePolicy.test.ts)、[api/services/knowledgeCustomerScope.test.ts](../../api/services/knowledgeCustomerScope.test.ts) |
| M14 AI 配置、供应商调用与调用资源控制 | [src/components/settings/SenseTimeSettingsCard.tsx](../../src/components/settings/SenseTimeSettingsCard.tsx)、[api/services/aiServiceConfig.ts](../../api/services/aiServiceConfig.ts) | [api/services/aiEndpointsChain.test.ts](../../api/services/aiEndpointsChain.test.ts)、[api/lib/llmFailures.test.ts](../../api/lib/llmFailures.test.ts) |
| M15 AI 中台智能体、工作流、数据目录和知识同步 | [src/pages/AiMiddle.tsx](../../src/pages/AiMiddle.tsx)、[api/routers/openjiuwen.ts](../../api/routers/openjiuwen.ts) | [api/integrations/openjiuwen.test.ts](../../api/integrations/openjiuwen.test.ts)、[api/services/openjiuwenKbSync.test.ts](../../api/services/openjiuwenKbSync.test.ts) |
| M16 GitHub 项目同步、Agent 接口和外部资产入口 | [MCP 入口](../../api/routes/mcp.ts)、[工具契约](../../api/application/mcp/tool.ts)、[个人令牌](../../api/services/quoteAgentService.ts)、[Codex 接入](../mcp-access.md)、[src/components/project/ProjectGithubPanel.tsx](../../src/components/project/ProjectGithubPanel.tsx)、[api/routers/githubIntegration.ts](../../api/routers/githubIntegration.ts) | [api/integrations/github.test.ts](../../api/integrations/github.test.ts)、[api/routes/mcp.test.ts](../../api/routes/mcp.test.ts) |
| M17 周报、待办、里程碑、看板和拜访简报 | [src/pages/WeeklyReport.tsx](../../src/pages/WeeklyReport.tsx)、[api/routers/weeklyReport.ts](../../api/routers/weeklyReport.ts) | [api/routers/weeklyReport.test.ts](../../api/routers/weeklyReport.test.ts)、[tests/weeklyReportPrint.test.tsx](../../tests/weeklyReportPrint.test.tsx) |
| M18 人员资源库、FAQ、话术和场景 | [src/pages/StaffList.tsx](../../src/pages/StaffList.tsx)、[api/routers/staff.ts](../../api/routers/staff.ts) | [api/routers/staffAccess.test.ts](../../api/routers/staffAccess.test.ts)、[tests/faqRiskFilter.test.tsx](../../tests/faqRiskFilter.test.tsx) |
| M19 数据库、附件恢复、队列、Outbox 与运行配置 | [api/queries/connection.ts](../../api/queries/connection.ts)、[db/schema.ts](../../db/schema.ts) | [api/queries/connection.test.ts](../../api/queries/connection.test.ts)、[tests/integration/migrations.test.ts](../../tests/integration/migrations.test.ts) |
| M20 CI、构建、测试与发布工具 | [.github/workflows/test-foundation.yml](../../.github/workflows/test-foundation.yml)、[scripts/ci/build-release.mjs](../../scripts/ci/build-release.mjs) | [tests/unit/frontendTypePolicy.test.ts](../../tests/unit/frontendTypePolicy.test.ts)、[tests/unit/environment.test.ts](../../tests/unit/environment.test.ts) |
| M21 原型、设计素材、内置资料和旧部署入口 | [src/prototype/README.md](../../src/prototype/README.md) | 先确认用途和调用，不预先标记可删 |

M05 客户概览布局（#272）：[正式页面](../../src/pages/CustomerDetail.tsx)保留查询、权限与路由，[概览组件](../../src/features/customer/CustomerOverview.tsx)组织原型板块，[资料映射](../../src/features/customer/customerOverviewModel.ts)保留单次来源并读取当前正式 POC／痛点模块。[模块查询](../../src/hooks/useCustomerModules.ts)为概览提供专属加载、错误和重试状态，读取失败时在模块区域提示重试，摘要、联系人及独立累计插槽继续显示。累计内容继续由既有入档任务接入插槽。验证入口为[组件](../../tests/customerOverview.test.tsx)、[字段映射](../../tests/customerOverviewModel.test.ts)和[四档页面回归](../../tests/e2e/customer-prototype.spec.ts)，[日期回归](../../tests/e2e/customer-visit-order.spec.ts)保留前序排序和来源断言，运行结果以本次隔离 CI 为准。

M16 项目原件下载（#402）由[公共注册表](../../api/application/mcp/projectTools.ts)按开关接入。[取件路由](../../api/routes/mcpDownload.ts)经[令牌与操作审计](../../api/application/mcp/tool.ts)调用[项目侧核销](../../api/application/project/mcp/libraryTransfer.ts)，[公共接入测试](../../tests/integration/mcpDownloadAccess.test.ts)覆盖申请、取件、撤权和传输收尾。

M16 项目只读 MCP（#383）从[工具定义](../../api/application/project/projectMcpTools.ts)进入[工作台概况](../../api/application/project/readProject.ts)和[分页读取](../../db/repositories/project/projectMcp.ts)。[项目模块卡](modules/project.md#项目只读-mcp383)记录公共授权边界和字段口径，[专项测试](../../tests/integration/projectMcpTools.test.ts)覆盖 RPC 调用及跨账号隔离。

M16 [项目侧统一导出](../../api/application/project/projectMcpTools.ts)还包含[任务、需求和风险](modules/project-mcp-business.md)、[计划、甘特图和进度](../tasks/397-project-mcp-plan.md)、[资料清单、详情和正文](../tasks/401-project-mcp-library.md)，共 12 项查询。[公共名单](../../api/application/mcp/projectTools.ts)决定实际开放范围。[组合测试](../../tests/integration/projectMcpBusiness.test.ts)核对跨模块查询及撤权。

M12 首次上传多份转写文字（#55）：页面继续调用现有生成和保存入口；[读取与校验](../../src/features/knowledge-pack/textFiles.ts) 复用原格式解析，[清单与读取代次](../../src/features/knowledge-pack/useTextFiles.ts) 管理有序追加、移除及迟到隔离。多文件保存为一份合并正文，不分别持久化原文件；已保存拜访补录仍由 #78/#209 承接。验证入口为 [组件回归](../../tests/processRecordingMultipleFiles.test.tsx) 和 [浏览器联合生成](../../tests/e2e/multiple-transcripts.spec.ts)。

## 公共影响与维护规则

M05 客户联系人姓名匿名（#409）：[主档设置](../../src/features/customer/ContactPrivacySettings.tsx)经[设置用例](../../api/application/customer/contactPrivacySettings.ts)与[配置仓储](../../db/repositories/customer/contactPrivacy.ts)保存；[纯姓名规则](../../domain/customer/contactPrivacy.ts)及[公开响应投影](../../api/application/customer/contactPrivacyProjection.ts)支持客户展示页，内部采纳与来源校验保留原值。[任务记录](../tasks/409-contact-privacy.md)记录默认开启匿名、原始资料沿用既有权限及本轮仅客户展示页的验收范围；其它入口的现存投影不代表全入口匿名承诺。

#225 由[承诺核对](../../src/features/knowledge-pack/CustomerCommitmentReview.tsx)挂载[累计预览](../../src/components/customer/CustomerArchiveReview.tsx)，[纯规则](../../domain/customer/archivePreview.ts)累计覆盖、追加、精确文本去重合并及暂缓，[比对适配](../../domain/customer/archiveComparisonPreview.ts)按字段展示可靠的承诺方/日期变更。当前不能正式采用的字段明确仅预览，并阻断整轮采用准备以免漏项；客户概览布局保持不变。范围、正式来源依赖及回归见[#225记录](../tasks/225-conflict-preview.md)。

#222 的拜访历史分析由客户材料区的 [历史选择组件](../../src/features/knowledge-pack/VisitAnalysisHistory.tsx) 经 [history router](../../api/routers/visitAnalysisHistory.ts) 进入 [历史读取用例](../../api/application/customer/visitAnalysisHistory.ts)，复用原文权限后读取 [快照仓储](../../db/repositories/customer/visitAnalysisHistory.ts)。[候选与引文规则](../../domain/customer/visitAnalysisHistory.ts) 保留结果内候选 ID、四类候选及原版 UTF-16 引文定位；[旧 service](../../api/services/visitAnalysisHistory.ts) 兼容分析引擎与路由。生成快照与人工修订总结分开，旧分析缺少材料来源时保留缺失状态；缺表列表为空、单条读取为 NOT_FOUND。材料及任务绑定、结果保存由 #209 接入同一事务。回归覆盖 [历史分析集成](../../tests/integration/visitAnalysisHistory.test.ts)、[组件交互](../../tests/visitAnalysisHistory.test.tsx) 和 [正式材料流程](../../tests/e2e/material-workflow.spec.ts)，当前组合结果按原 PR 的隔离 CI 记录。

#223 从核对页的 [固定候选列表](../../src/features/knowledge-pack/FixedAnalysisCandidates.tsx) 打开 [原文定位](../../src/components/customer/CandidateSource.tsx)，每次读取由服务端检查固定客户、拜访、批次与材料版本权限。[候选行适配](../../src/features/knowledge-pack/candidateRows.ts) 保留原分析身份、生成槽位及原已有行动项引用，当前编辑值仅在关联明确时供比对使用。[完整引文定位规则](../../domain/customer/visitAnalysisHistory.ts) 由固定材料生成及读取展示共用，重复、缺失或区间失效时给出来源反馈。无版本生成入口继续兼容原定位语义。数字候选映射与正式采用由 #352 接续，累计比对和预览沿 #224/#225 交付。回归见 [候选行](../../tests/unit/candidateRows.test.ts)、[原文组件](../../tests/candidateSource.test.tsx) 和 [正式材料流程](../../tests/e2e/material-workflow.spec.ts)。

M05 客户沟通日期排序（#350）由 [CustomerDetail](../../src/pages/CustomerDetail.tsx) 使用 [纯日期规则](../../domain/customer/visitOrder.ts)，沿用读取仓储的实际拜访时间、登记时间、ID 降序。缺失或非法拜访时间置于有效日期后，显示回退到登记时间或时间未记录。显式 visit 选择和最近已整理过滤保留原入口。回归见 [日期边界](../../domain/customer/visitOrder.test.ts) 与 [正式页面](../../tests/e2e/customer-visit-order.spec.ts)。客户权限、读取编排及其他页面逻辑沿原位置继续迁移。

M08 风险人员保存（#254）：[人员用例](../../api/application/project/riskPeople.ts) 组织权限、版本及事务内操作；[纯人员规则](../../domain/project/riskPeople.ts) 处理去重、角色互斥及历史资格；[人员仓储](../../db/repositories/project-risk/riskPeople.ts) 持有 SQL、同步事务及旧 owner 入口适配。验证入口为 [真实 HTTP/SQLite](../../tests/integration/riskPeople.test.ts) 和 [浏览器](../../tests/e2e/risk-people.spec.ts)，与 #253/#256 的共享整合及未验项见 [本单记录](../team/feature-254-risk-people.md)。

M08 风险新增与内容/程度编辑（#253）：[应用编排](../../api/application/project/riskOperations.ts)与[共享权限](../../api/application/project/riskAccess.ts)通过最小操作接口调用[事务仓储](../../db/repositories/project-risk/riskEditingRepository.ts)及[权限读取适配](../../db/repositories/project-risk/riskAccessRepository.ts)；[纯计算](../../domain/project/riskEditing.ts)、[回执哈希](../../api/core/project/riskOperationKey.ts)各归职责层。原路由/页面入口兼容，状态及 AI 接纳链路尚未随本单迁移；边界与联合验收见[任务记录](../tasks/253-risk-editing.md)。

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

M08 风险状态/应对与统计（#255）：[状态用例](../../api/application/project/riskStatus.ts) 复用第一批权限/回执与事务仓储，[状态和统计纯规则](../../domain/project/riskStatus.ts) 校验关闭措施并统计 open+mitigating，[风险查询仓储](../../db/repositories/project-risk/riskQueries.ts) 统一有效集合。[行内组件](../../src/features/project/risk/RiskStatusMitigation.tsx) 保留草稿并核对原操作。验证/依赖和未迁范围见 [任务记录](../tasks/255-risk-status.md)。

### #256 风险图片入口

风险图片由 [RiskImages功能组件](../../src/features/project/risk/RiskImages.tsx) 和 [上传回执协调](../../src/features/project/risk/riskImageUploads.ts) 经 [projectRiskImages HTTP路由](../../api/routes/projectRiskImages.ts) 调用 [riskImages应用服务](../../api/application/project/riskImages.ts) 与 [riskImagesRepository](../../db/repositories/project/riskImagesRepository.ts)。原fusion组件路径仅兼容转发；应用通过最小操作接口调用仓储，SQL与真实事务留在仓储。复用风险权限及附件底座；关联表、操作回执和文件意向位于 [独立schema](../../db/project-risk-images-schema.ts)。测试及生命周期边界见[项目模块卡](modules/project.md#风险图片256)。

M08 单条风险删除（#257）：交互 `src/features/project/risk/DeleteRiskButton.tsx` / `RiskDeletionCleanup.tsx`，接口 `projectRiskDeletionProcedures`，应用 `deleteRisk`，数据 `db/repositories/project-risk/riskDeletion.ts`；有效过滤接 #255 riskQueries，同批迁移事实搜索SQL到 project仓储。人员/图片/AI历史和升级边界见[任务记录](../tasks/257-risk-deletion.md)。

M06/M12 知识包新建项目与原件关联（#382）先接[编号预留和来源仓储](../../db/repositories/knowledge-pack/projectMaterials.ts)、[升级与接口交接](../deployment/database-bootstrap.md)及[隔离验证](../../tests/integration/knowledgeProjectMaterials.test.ts)。页面采纳、受控暂存和项目资料登记分别由 #374、#381、#380 接入。

M08 资料库仓库信息（#270）：[项目模块卡](modules/project.md#资料库代码仓库270)、[应用用例](../../api/application/project/libraryRepositories.ts)、[事务仓储](../../db/repositories/project/libraryRepositories.ts)、[HTTP 验证](../../tests/integration/libraryRepositories.test.ts)。

M06 批量上传（#275）：[批次组件](../../src/features/project/library/BatchUploadDocuments.tsx)、[操作结果](../../api/application/project/libraryUploadOperation.ts)、[回执仓储](../../db/repositories/project/libraryUploadOperation.ts)；范围与验证见[任务记录](../tasks/275-library-batch.md)。

#330 [逐项提交和有限回读](../../src/features/project/library/batchUpload.ts)与[会话恢复](../../src/features/project/library/uploadRecovery.ts)只在原操作上恢复。失联后每项最多查询 4 次、20 秒，pending 不抢占写入，自动恢复只查不发。历史回读不占本批 20 个选件名额；重选原件需同名且[文件摘要](../../src/features/project/library/libraryFileDigest.ts)匹配，没有校验值的旧记录只能读回执。

M08 资料名称、阶段和分类数量（#268）：[编辑组件](../../src/features/project/library/LibraryMetadataEditor.tsx)、[应用用例](../../api/application/project/libraryMetadata.ts)、[同步事务仓储](../../db/repositories/project/libraryMetadata.ts)、[共享纯规则](../../domain/project/libraryMetadata.ts)。旧 projectMemory 两个接口兼容转发；范围及相邻未迁链路见[项目模块卡](modules/project.md#资料名称阶段与统计268)。

M06/M08 资料库回收站（#277）沿用资料归档字段与仓库稳定 ID，经[应用用例](../../api/application/project/libraryRecycle.ts)协调可逆转换、审计及原操作回读。普通访问、历史引用和同步的边界见[项目模块卡](modules/project.md#资料库回收站277)。

M16 GitHub 同步在[应用层](../../api/application/project/libraryGithubSync.ts)领取同步、核对绑定版本并处理结果；[同步仓储](../../db/repositories/project/githubSyncRepository.ts)与资料库读取共用项目内仓库的有效范围。

M06 项目导出 ZIP（#305）从[下载入口](../../src/features/project/export/downloadZip.ts)到[资料包用例](../../api/application/project/exportZip.ts)，按授权清单复用原件与图片读取。见[模块卡](modules/project.md#服务端项目资料包305)和[验收记录](../tasks/305-project-zip.md)。

M06/M08 资料库回收站彻底删除（#278）经[libraryRecycle 接口](../../api/routers/projectLibraryRecycle.ts)进入[项目清理用例](../../api/application/project/libraryPurge.ts)。[引用查询](../../db/repositories/project/libraryPurgeReferences.ts)和[事务仓储](../../db/repositories/project/libraryPurge.ts)判定历史保留与当前持有人；[文件清理](../../api/core/project/cleanLibraryOriginal.ts)处理单个已登记原件。[模块卡](modules/project.md#资料库回收站彻底删除278)说明适用权限及恢复入口。

## 知识包客户选择（#84）

新拜访入口 `/#/process-recording` 的客户名称与行业交互位于 [CustomerIdentityFields](../../src/features/customer/CustomerIdentityFields.tsx)，页面继续持有并保存草稿。仅用户选择客户时使用既有 `customerGroup.directory` 的名称与行业，切换新客户清空这两项；目录刷新不重置手改值，不带入历史拜访目的、日期或参与人。行业数据源由 [masterRead 应用用例](../../api/application/customer/masterRead.ts) 组织，复用 [masterRead 仓储](../../db/repositories/customer/masterRead.ts) 和 [historicIndustry 规则](../../domain/customer/masterAccess.ts)，优先读取主档，缺值时回退有效历史行业。原拜访材料参数仍由 `ExistingVisitRecording` 宿主处理。专属回归见 [组件测试](../../tests/processRecordingExistingCustomer.test.tsx) 和 [浏览器测试](../../tests/e2e/existing-customer-prefill.spec.ts)。

### #380 知识包采纳到项目

[项目子契约](../../contracts/projectKnowledge.ts) → [同事务适配](../../api/application/project/projectKnowledge.ts) → [子项](../../api/application/project/knowledgeItems.ts) → [项目仓储](../../db/repositories/project/projectKnowledge.ts)。[需求关联规则](../../domain/project/projectKnowledge.ts)仅用于知识包。交接、回读及验证见[项目模块卡](modules/project.md#380-知识包联合采纳)。

选中原件时先走[项目原件准备](../../api/application/project/knowledgeOriginals.ts)，在原有事务内[登记资料并绑定来源](../../db/repositories/project/knowledgeOriginals.ts)。项目侧消费 #382 预留，受控材料来自 #381，最外层采纳由 #374 持有。

## 客户详情新拜访与可恢复草稿（#351）

客户详情的记录拜访入口使用 `newVisitCustomerGroupId` 与完整 `returnTo`，由 `src/features/knowledge-pack/newVisitContext.ts` 校验，与原拜访固定材料协议独立。`RecordingDraftTransitions` 通过既有主档授权与公开目录按稳定 ID 读取当前名称行业，组织确认、归档、恢复及历史稿显式导入；读取所选归档前即持有整个切换锁，主表单不能在读取期间发起转写或生成，页面异步结果按草稿代次及请求身份回写。文字文件解析结束前，继续当前草稿、重读客户及归档转换共用禁用门禁，保留在途解析代次和完成结果。`recordingDraft.ts` 保留旧单文件与忙状态恢复，活动草稿改为账号键。`draftArchive.ts` 用 IndexedDB 持久化账号归档及原始 File；归档和首次原件共用事务，归档只保存经账号核对的稳定原件引用，旧内嵌 File 归档在读取时原子迁移。恢复、重入和文字重读复用原件编号，活动稿未接纳时仅回收本次尚未发布的随机新副本，事务完成后才替换活动稿。历史无引用副本的全量清理待单独协调，不扫描删除其他标签页可能仍持有的原件。`DraftArchiveControls` 提供当前账号的找回入口，文字读取代次继续由 `useTextFiles` 隔离。

保存复用原 `createFromPack` 与 `saveVisitMaterials` 及 #338 的同一负责人规则，两操作按各自既有资格校验。旧全局稿归属未知，确认导入并校验当前客户访问后迁入账号稿，旧版未留存的原件需重选。定向回归为 `tests/processRecordingCustomerContext.test.tsx`、`tests/processRecordingDraftArchive.test.tsx` 与 `tests/e2e/customer-visit-context.spec.ts`，实际结果绑定本单组合 CI。
