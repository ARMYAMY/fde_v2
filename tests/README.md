# 第一批远程测试

CI 首批优化保留全部必要检查：Private 时单路完整业务，Public 使用免费标准 Runner 时拆成后端/覆盖率、前端质量和浏览器三路并行；普通文档轻量验证，部署专项按完整 PR 范围选择。原生依赖在断网构建层缓存，每个候选仍验证缓存身份并运行所选测试。规则、性能状态与历史记录见 [CI 优化说明](../docs/team/CI_OPTIMIZATION.md)。

当前统一执行地点是GitHub托管的临时环境，不在用户电脑运行测试或构建，也不使用生产服务器。`Isolated test foundation` 覆盖目标为 main、dev-architecture 的 PR，以及两条分支的 push；已有特殊目标过滤保留。检查对应本次 PR 来源、目标和被测提交，任务分支检查不代替合入后的集成检查。工作流没有合并或部署步骤；仅 main 手工触发且检查成功、非 rollback-only 时可以保留正式发布附件。dev-architecture 手工运行只用于验证，不生成正式 main 发布附件。

全仓串行 Vitest 与 V8 覆盖率、完整串行 Playwright 套件在 foundation 启动器内各使用 8 分钟子进程上限，其余检查组使用 4 分钟上限。浏览器套件扩展至 79 项后，合并候选曾在前 77 项通过时触发旧 4 分钟上限（[失败记录](https://github.com/ARMYAMY/fde_v2/actions/runs/48002593839)），因此仅为完整浏览器组设置独立预算；单用例超时、零重试、单 worker、完整报告门禁与外层 15 分钟容器上限保持不变。用例自身的超时仍由 Vitest / Playwright 配置控制。Actions 控制台输出普通测试日志，完整报告帧保存在宿主临时日志中，由原收集器校验后上传附件。 此前 #214 / PR #247 按用户指定协调将浏览器整组预算提高至 6 分钟；与 #218 的增长后套件整合后统一为上述 8 分钟，保持双方的断言和隔离门槛。

## 客户资料组合链路（#209 / #78）

主控分支整合 #290 固定接口与知识包核对页。`materialBootstrapUpgrade.test.ts` 保留15、16、17步原始清单，验证新增第18步只映射真实登记正文、保留账号/拜访/原文/历史记账、重复升级和末步失败整笔回滚；不从 transcripts 猜版本。前17步保留 #280/#281 增量，正式请求不创建表。

`playwright.material.config.ts` 单独启动 `materialE2eServer.ts`，使用完整发布建库清单、真实API/队列/SQLite，仅模型边界使用本地合成服务。四档宽度验证第二批补录、跨浏览器恢复、旧版读取、打开退出不调模型、已入队丢响应后的同请求重试、编辑后保存原拜访与刷新读回。权限、过期核对、失败任务及事务回滚由客户后端测试补齐。它不是线上模型质量或服务器验收。

主浏览器夹具仅追加材料的正式建库SQL，不修改 #281 的知识库夹具；独立材料运行的真实结果、失败和截图汇入同一报告。主浏览器组保留 #280 的10分钟预算，专项2分钟，单用例45秒、零重试及外层15分钟不变；JSON仍限4MiB，截图独立保留1天。新增测试定义和配置不代表已通过，实际结果绑定组合HEAD及CI。

## 检查范围

1. `tsconfig.tests.json`：服务端与新增测试的类型检查；与 `tsconfig.server.json` 一并纳入 domain 全目录及同目录测试，避免纯规则迁出 api 后漏检。前端批准基线与依赖锁文件不因本次项目更新样板改变。
2. `vitest.foundation.config.ts`：测试环境守卫，以及真实Hono/tRPC、身份上下文、JWT、SQLite和业务事务的集成检查。
3. `vitest.ci.config.ts`将原有回归和新增用例合并运行，生成 API、契约、domain 与 db/repositories 代码的 V8 覆盖率，并将 domain 内的测试纳入发现范围。保留旧`test`入口；统计明确排除启动器、独立解析 Worker 和手工 smoke 脚本，不包含前端、浏览器及独立子进程执行过程，不能称为整个应用的覆盖率。`tests/coverage-baseline.json`继续固定整体基线和逐项列出的关键文件最低值；项目权限原实现迁至 `domain/project/access.ts` 后，关键门槛等值转移，行与分支仍均要求 100，旧 `api/services/projectPolicy.ts` 只兼容重导出。密码登录的 `domain/identity/login.ts`、`api/application/identity/login.ts`，以及项目更新的 `api/application/project/updateProject.ts` 也分别要求行、分支覆盖率 100。不能通过只统计重导出空壳降低门槛，现有模型传输层等其他门槛也继续保留；关键文件缺失或指标下降会失败。上述是配置要求，不是本轮实测结果。账号生命周期分支当前门槛仍低于90%，不是最终目标。
4. `tests/integration/migrations.test.ts`：九个项目Expand迁移在虚构历史数据库上执行两次，检查业务记录、账号状态、事件幂等、完整性及外键。用正式备份工具备份运行中的WAL数据库，恢复到新路径后验证一致性，并检查拒绝覆盖已有备份。
5. `playwright.config.ts`：在容器内构建真实前端，使用真实Hono/tRPC和独立SQLite启动仅监听回环地址的测试服务，再执行浏览器用例。原型入口必须不存在。浏览器重试次数为0。
6. `frontend-type-gate.mjs`：以已批准提交`86c2fe3e5d4b14e5bc5130ef7bbb1afcac6eb653`的只读源码快照为基线，在同一离线环境编译两份前端。比较文件、错误码、完整错误信息及源码行的指纹和重复次数，拒绝等量替换错误或新增重复错误。行号移动不影响比较。编译配置及锁文件不一致时失败，不能通过关掉检查放行。当前批准基线要求零类型错误；后续依赖或编译配置更新时显式升级基线，并继续要求零错误。
7. `projectRecovery.test.ts`：用正式SQLite在线备份工具与不可变原文件清单联合恢复，包含归档版本、文本资料、确认记录、账号状态与下载权限。备份后的新上传不混入旧快照；缺文件、哈希错误、坏清单、软硬链接和覆盖既有恢复目录均拒绝。这里只是合成数据的恢复流程演练，不是新增生产自动备份工具或真实服务器灾备验收。
8. `llmFailures.test.ts`：不请求外部模型，模拟连接超时、收到响应头后正文停滞、HTTP错误正文、任意连接异常、缺密钥和空完成结果。浏览器另外模拟AI提交503，确认旧摘要仍可查看且需求、资料仍能手工维护。该浏览器用例模拟接口故障，不能等同于真实模型故障的全链路演练。

HTTP集成通过Request/Response适配器分发，不启动端口或后台Worker；它不等于浏览器、TCP服务或生产验收。新HTTP用例覆盖账号撤销、管理员自保护、四类项目角色、原文与下载权限、跨项目隔离、需求确认权限、乐观锁、Outbox失败回退及遗留写接口不可用。

项目读取样板新增 `api/application/project/readProject.ts` 的四个读取用例及 `domain/project/access.ts` 权威规则。`authHttp.test.ts` 中按三个访问级别展开的角色／响应兼容检查，加上非零跨项目统计、过滤分页、匿名／非法编号／缺失项目边界，共定义六项读取场景；其中非零成员、历史和统计用于发现聚合串项目，业务记录前后比较不把既有登录日志算作项目写入。实际验证以 [PR #114](https://github.com/ARMYAMY/fde_v2/pull/114) 的被测提交及检查记录为准。

[Issue #115](https://github.com/ARMYAMY/fde_v2/issues/115) 的密码登录样板在同一 HTTP 测试文件中补充账号状态拒绝、通用凭据错误、旧哈希升级、原响应与 Cookie、限额、成功后清账号失败计数、非法输入、成功日志故障等场景；另验证非 `1234` 密码且 `mustChangePassword=true` 的受限会话、项目访问拒绝、改密后撤销旧会话及恢复访问。旧顺序保持为按需哈希升级、成功日志、清账号失败计数、令牌、Cookie；日志故障会返回失败且不设置 Cookie，但已完成的哈希升级可能保留，这是明确记录并测试的既有部分成功风险。本轮未改变其事务或重试语义。测试沿用真实 Hono/tRPC 适配、JWT 和合成 SQLite，不请求真实 OAuth 或外部服务；源码与测试定义不等于 CI 通过，结果以 Issue #115 关联 PR 的被测提交及检查记录为准，也不代表全身份模块或全量 A、B、C 已完成。

[Issue #118](https://github.com/ARMYAMY/fde_v2/issues/118) 的项目 update 样板在 `authHttp.test.ts` 定义 12 个 HTTP 测试实例：普通字段、负责人／管理员修改访问级别、三类访问级别权限、`canViewConfidential=0` 成员／观察者拒绝、匿名／非法／跨项目边界、重复版本、空变更旧版本、原响应快照与数据库新元数据，以及 Outbox 真实插入故障的整笔回滚。另在真实处理完成后丢弃适配器响应，验证客户端报错、服务已提交、旧版本重试不重复写；不冒充 TCP 或浏览器故障恢复。旧响应与空变更行为是兼容边界，不是推荐新设计；只迁移 update，创建、成员、阶段和 AI 沿用原实现。实际验证、评审与合入证据以 Issue #118 关联 PR 的被测提交和 CI 为准，测试定义不能当作通过结论。

## 并发与重启恢复

Issue #120 的 `tests/integration/projectAiPipeline.test.ts` 从真实 Hono/tRPC、JWT 与私有 SQLite 提交已解析文本分析，由正式队列领取和 `workspaceAiJobHandlers.project_candidate_extract` 生成非空需求候选，再经 HTTP 人工编辑确认，核对正式需求、证据、审计、事件、Outbox 和事务内直接创建的摘要任务。候选不预置，只有模型边界使用受控响应；源解析、摘要执行、真实模型、TCP 与前端不在该测试范围内。

同一链路还覆盖请求丢响应后的重试、run 已持久化但入队失败后的恢复、模型超时退避与次数耗尽后显式重试、候选保存失败、Outbox/摘要入队失败的整笔回滚、同进程两个 HTTP 确认只成功一次，以及跨项目、零保密授权、只读身份与原文证据篡改。并发 HTTP 使用同一进程，不能替代下述双进程测试；抽取租约失效/迟到输出、来源在排队期间变更及九类候选全链路仍需另验。实际结果以本次 PR 对应提交的 CI 为准，新增测试定义不表示已经运行通过。

[Issue #123](https://github.com/ARMYAMY/fde_v2/issues/123) 在同一私有 SQLite 文件中另定义 13 个 `requestProjectOrganize` 主入口测试实例，保留上述 requestAiAnalysis 的 13 项回归。启用的解析/整理开关仅属于该测试文件夹具；匹配正式解析版本的已解析文本直接复用，模型边界受控，不把格式解析/OCR 或真实模型质量算作本链路验收。真实 project_organize Worker 贯通非空需求候选、HTTP 人工编辑确认和正式记录；入队 SQL 触发器失败后，以两个同进程 HTTP 重试检查原 run/业务键任务恢复。另验丢响应、已有任务四种状态、其他 run 状态无任务时保留旧行为、真实低置信度等待确认及权限/来源/版本拒绝。原实现仅恢复断言失败的证据见 [首轮 CI](https://github.com/ARMYAMY/fde_v2/actions/runs/46367286234)；修复后及实际 dev push 的结果统一记录在 [PR #124](https://github.com/ARMYAMY/fde_v2/pull/124)。同进程交错不是双进程争抢或租约演练，HTTP 适配器也不是前端/TCP/服务器验收。

本批最小拆分只将 `requestAiAnalysis` 的请求编排迁至 `api/application/project-ai/requestAnalysis.ts`，资料查询/run 写入迁至 `api/repositories/projectAiAnalysisRepository.ts`；原路由检查顺序、输入输出、生成及确认引擎不变。数据库连接由测试绑定到守卫目录中的独立真实 SQLite/WAL，SQL 与事务不模拟；未修改共享测试环境守卫、CI、覆盖率或类型基线。

`concurrencyRecovery.test.ts`在同一隔离容器中启动两个独立Node进程，各自打开同一个临时WAL数据库。IPC和测试文件屏障控制“读完尚未写入”及“已完成副作用尚未确认”的交错，不依赖随机睡眠，也不替换业务服务或写入SQL。

- 并发领取与入队：同一任务只能领取一次，同一业务键只产生一行。
- HTTP写入：相同项目或需求版本的两个提交，只保留成功请求的对象、审计、时间线、Outbox及修订号；旧版本失败。
- 项目 update：两个独立 PID 在事务前受控交错提交同版本，要求一胜一 CONFLICT；项目字段、记忆修订、审计、访问历史、事件与 Outbox 精确匹配胜者，失败者不能留下任何附属记录。
- AI审核：同一候选被两进程同时采纳，只形成一份正式需求、证据和摘要任务。
- 锁回收：旧扫描不能清掉新令牌或刚续租的锁；旧令牌不能完成、失败或修改新执行。
- 进程中断：仅终止本用例创建的子进程，分别在副作用前、未提交事务中和副作用后终止。新进程读取持久化任务；未到期锁保留，过期后恢复。
- 调度器：真实轮询不重叠，启动时尚未过期的孤儿锁会在后续轮询回收，无需再重启一次。

`workerLifecycle.test.ts`使用私有真实SQLite及正式队列服务，补充退避、最大尝试次数、手工重试、错误截断、进度边界、调度停止和单次轮询故障恢复。该文件用于覆盖率统计；独立进程场景不并入V8覆盖率数字。

中断用例中的业务副作用使用有唯一键的虚构表，验证受控幂等处理器的重放，不代表所有真实AI、外部GitHub、文件或第三方副作用已保证恰好一次。进程SIGKILL也不等于整机掉电或磁盘损坏测试。

[Issue #125](https://github.com/ARMYAMY/fde_v2/issues/125) 仅迁移整理请求：原路由保留接口检查，应用用例移至 api/application/project-ai/requestOrganize.ts，SQL 移至 db/repositories/project-ai/organizeRepository.ts。现有26项 pipeline 及 Excel 失败重试等测试不弱化；正式执行结果查关联 PR，不将路径迁移当作新功能验收。db 已被类型/源码检查纳入；项目模块增加新仓储归属，覆盖 include 增加 db/repositories/**/*.ts，原数字门槛不变，防止移动实现后漏统计。其他 api/repositories 与连接属于待迁过渡，不在本批全量搬动。

## 候选规则兼容验证

[#179](https://github.com/ARMYAMY/fde_v2/issues/179) 的[去重测试](unit/projectAiCandidateRules.test.ts)对照[合成夹具](support/projectAiCandidateGoldens.ts)中 12 组固定材料和 SHA-256，涵盖九类候选、缺省字段、显式 undefined/null 与项目变化。[证据测试](unit/projectAiCandidateEvidence.test.ts)从 Worker 传入生成用例的回调检查原文 UTF-16 偏移、表格歧义及 OCR 回退，同时检查旧公开入口的展示和引用匹配。生成、真实 SQLite 保存与人工确认由原 projectAiPipeline 和 projectAiWorkflow 测试覆盖。

## 九类候选确认的行为基线

[#185 的测试 PR #186](https://github.com/ARMYAMY/fde_v2/pull/186) 随 `7ba5bde` 合入。其 [62 项工作流测试](../api/services/projectAiWorkflow.test.ts) 覆盖九类正式写入、各入口的证据取值、同类与混合批次顺序、预览后依赖或修订变化、批次末端故障的整笔回滚。[旧实现 CI](https://github.com/ARMYAMY/fde_v2/actions/runs/46835152047)

[#188](https://github.com/ARMYAMY/fde_v2/issues/188) 的回归范围包括同一组工作流用例、[HTTP 与 Worker 贯通测试](integration/projectAiPipeline.test.ts) 和 [双进程并发测试](integration/concurrencyRecovery.test.ts)。迁移后的运行结果以 #188 对应合并候选的隔离 CI 为准。

## 数据与隔离

[Issue #128](https://github.com/ARMYAMY/fde_v2/issues/128) 迁移候选生成主体，旧 Worker 入口委托 api/application/project-ai/extractCandidates.ts，查询和候选/run 保存事务位于 db/repositories/project-ai/candidateRepository.ts。旧去重键/证据定位通过内部普通函数参数保持单一实现，生成专用去重 SQL 随事务迁到仓储。原26项 pipeline、生成工作流及文件故障回归不弱化；提示词/模型参数与 SQL/事务另作静态对照，不能用静态对照替代运行。db/project-ai 已被类型、模块和覆盖纳入，本批不修改配置或门槛；新文件是否实际覆盖以本 PR 的隔离报告核对。未运行实际 dev push 检查（PR 尚待用户评审 Agent，通过前不合并），不调用真实服务器、模型或数据。

- 只用虚构用户和项目。不得加入真实密码、生产数据库、客户文档或模型凭证。
- 真实 AI 联调用例（`*.real.test.ts`）通过指定文件手工运行，断网 CI 跳过这些用例，仍执行本地替身及回环 HTTP 测试。
- 每次启动器生成独立`.local/test-runs/<UUID>`、SQLite、文件目录与匹配的标记。环境守卫在应用导入前运行；不要手工绕过守卫以运行本机测试。
- 操作系统隔离由工作流的Docker配置提供：断网、只读根文件系统、只读原始源码、独立临时副本、2个CPU、5GiB内存、512个进程、3GiB临时磁盘及15分钟容器超时。浏览器和测试服务共用容器回环地址，不映射宿主端口。
- 临时空间显式允许执行原生依赖，同时禁用设备文件和提权位；测试不能访问宿主机服务或生产地址。
- 依赖下载阶段不运行项目生命周期脚本。SQLite原生依赖只在断网容器编译。
- 用例之间使用SQLite保存点回退；这是数据库事务，不是文件清理。没有自动文件批量删除脚本。

## 查看结果与处理失败

打开PR的检查项，再打开`foundation`作业。日志按`CHECK_START`、`CHECK_PASSED`、`CHECK_FAILED`显示类型、单元/HTTP/迁移/覆盖率、前端构建、测试服务准备和浏览器流程。任何一组失败都停止后续执行；未运行的检查不能记为通过。

检查结束后，宿主工具接收三个有大小限制的普通JSON文件。浏览器报告只保留测试状态、错误及截图路径，单文件上限仍为 4 MiB；覆盖率和前端类型报告仍为 2 MiB。Base64 文字报告帧行上限为 6 MiB，普通日志行仍为 3 MiB；超限、缺报告、失败/跳过/flaky 用例或 producer 非零退出均不可放行。截图不再编码进JSON或日志：Playwright标准JSON完成后，专用reporter将原有截图原字节保存到现有`/vm-fixture`临时卷；容器停止后，宿主从固定目录读取tar流，只复制JSON逐项引用且大小/摘要匹配的普通PNG/JPEG，不执行tar解包命令，不接受链接或任意路径。测试程序不能写宿主报告目录或取得上传凭据，原离线、源码只读和资源限制保留。

Actions摘要显示执行数量及失败原因；文字结果在`isolated-test-reports-<lane>`，图片在`isolated-browser-screenshots-<lane>`，均按现有工作流保留1天。结果中`screenshots/shot-*.png|jpg`对应图片附件的文件名。即使测试失败，也先保留可用结果和截图，再报告失败；没有完成标记或报告仍拒绝通过。归档失败不当成产品断言失败，但CI不会伪装为通过；此项不增加自动重跑，不改既有用例、截图质量、测试范围或超时。新增合成报告回归由同一隔离CI的scope作业发现执行，不在成员电脑运行。

`scripts/ci/Dockerfile.lock`用于在受控远程准备环境中更新依赖锁，不参与正常测试。其文本输出必须有结束标记并匹配SHA-256；截断日志不得作为完整锁文件。

首次环境搭建可能暴露配置错误，应修复后提交新版本。业务用例偶发失败不能靠重复重跑变绿放行，必须定位原因。AI审核浏览器用例只植入有证据的虚构候选，验证人工编辑与正式写入，不调用模型或OCR。

本批迁移与联合恢复测试是合成历史结构与样本，不是最新生产数据库和文件副本。完整生产灾备、真实模型质量、所有格式OCR、长时稳定性及性能仍需要后续验收。覆盖率先建立实测基线，不能通过缩小统计范围或把未覆盖文件排除来提高数字。仓库设置中的必需检查/分支保护需另行配置，不能仅凭工作流存在就宣称已阻止绕过检查的合并。

## 单风险删除（#257）

`integration/riskDeletion.test.ts` 经真实Hono/tRPC、合成SQLite/文件验证权限、版本、事务回滚、重复/丢响应、人员图片历史、AI引用、旧入口拒绝、在途上传与清理失败重试。`e2e/risk-deletion.spec.ts`覆盖四档宽度确认/取消/第二账号/空态、冲突重试及编辑→人员→图片→关闭/重开→删除。数据库bootstrap/upgrade追加13步来源到删除第14步的保留性检查。定义不等于通过，正式执行仅隔离CI；结果必须绑定本次head/base/候选，依赖旧CI不能替代。

## 资料名称与所属阶段（#268）

[HTTP/SQLite 回归](integration/libraryMetadata.test.ts) 覆盖跨账号/跨项目权限、空白/非法/超长名称与阶段、同项目大小写重复和排除自身、仅改请求字段、206 条完整有效统计、归档过滤、旧版本拒绝、事务末端故障回滚与成功丢响应后旧请求无重复副作用。[浏览器回归](e2e/library-metadata.spec.ts) 在 1440×900 / 390×844 下验证取消、失败保稿、显式核对版本、丢响应回读、刷新/第二账号、阶段/搜索/空态/数量、旧本地覆盖隔离与原文件字节保持，正常操作段检查 console/pageerror 和横向溢出并留图；故障注入段允许预期的 HTTP 冲突/网络失败日志。

本机只检查源码差异、范围和链接；这些新增用例尚未执行，正式结果须绑定获准推送后的隔离 CI 的 head/base/候选/tree。#275 上传共同名称规则与 #276 授权下载仍须在整合候选联合验收，不能用 #274 的旧 CI 代替。

## 资料库回收与恢复（#277）

[生命周期 HTTP 回归](integration/libraryRecycle.test.ts)、[文件与历史证据回归](integration/libraryMetadata.test.ts)、[绑定与同步竞态](integration/libraryRepositories.test.ts)和[双账号浏览器回归](e2e/library-recycle.spec.ts)通过既有隔离 CI 运行。[预览与原件下载联合回归](e2e/library-recycle-preview-joint.spec.ts)保留回收前的原件地址，验证已打开页面及旧链接的访问变化、恢复后的文件字节，以及项目外账号在三个阶段的权限。

## 资料库回收站彻底删除（#278）

- [HTTP/SQLite 回归](integration/libraryPurge.test.ts)经真实应用入口验证双账号可见性、撤权与负责人交接、确认期间恢复或新增历史引用、跨项目共享原件、远端 Git 保留、数据库写入失败整体回滚、磁盘错误、删除原件后回执未完成、响应丢失重试、清理前后容量，以及时间线不暴露存储标识和清理凭据。并覆盖已选资料被删除后，迟到的 AI 整理请求不能写入悬空来源。
- [原件验证](unit/libraryPurgeOriginal.test.ts)覆盖重复清理、登记与字节不一致、异常链接和存储不可用；[组件回归](libraryPurge.test.tsx)覆盖引用阻断、共享文件提示、失效确认、待清理回读以及普通成员和示例项目的入口。
- [浏览器回归](e2e/library-purge.spec.ts)使用两名合成用户，覆盖上传、授权查看或下载、回收、恢复、再次回收、取消确认和彻底删除。检查旧原件地址、另一账号的列表及计数，还有丢失响应后核对同一操作。现有 #269、#276、#277 回归继续运行。
- 本机只做静态核对。上述回归在隔离 CI 对本次合并候选执行，#297 的分支检查不能代替 #278 的结果。验证记录及回退边界见[任务记录](../docs/tasks/278-library-purge.md)。
