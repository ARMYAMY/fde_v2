# #352 固定承诺采用与联合事务交接

Refs #352、#374、#375、#382。负责人 Leoooolily；2026-12-23 接续原第八阶段，原作者、贡献和建议 8 分保留。最新同步目标为 `fe3809e65b9f370e30a0675b90129631595967e5`（#357、#387、#395、#378 已合入）；前轮测试目标 `a7c751afac61141e01f5b61cfef2b5140cbf5c9a` 的结果单独保留。本轮功能开发需持续按《功能开发随同架构重构-Codex执行要求.md》整理架构，本地原文路径为 `/Users/liulixia1/Downloads/功能开发随同架构重构-Codex执行要求.md`，后续交接继续传递。

## 正式链路与职责

- 交互：原拜访 `ExistingVisitRecording` 已提交 `candidate.reviewCommitments`，保存原请求、丢响应后原参重放及最终编辑值。`CustomerCommitmentReview` 负责比对与决定出口。客户详情已有 `CustomerCommitmentArchive` 累计挂载，本轮未修改共同宿主。
- 应用：`api/application/customer/commitmentAcceptance.ts` 统一权限、固定材料、版本、计划、采用、审计和事件。旧 `candidate.accept` 固定核对转入同一核心；没有材料/历史绑定的真正旧入口保持原行为。
- 业务：`domain/customer/commitmentAcceptance.ts` 校验最终值、原槽位、来源保全和日期；不是通过槽位位置查找数据库候选。
- 技术：`api/core/customer/materialIdentity.ts` 生成核对 token 和审计回执摘要。它们不是 #382 的业务核对号或提交号。
- 数据：`db/repositories/customer/commitmentAcceptance.ts` 持有 SQL/CAS/事件/审计写入；沿现有 `AppTransaction` 同步事务。累计读取及来源验证分别归 `commitmentArchiveRead` 应用和仓储。
- 基础设施：沿现有 GitHub 隔离 CI；本轮没有新增依赖、初始化步骤、公共注册或 CI 改动。

## 固定绑定示例（合成）

```json
{
  "customerGroupId": 31, "visitId": 51, "batchId": 71,
  "version": 2, "taskId": 81, "summaryId": 701,
  "analysisVersion": 1,
  "candidateBindings": {"commitment:customer:0": 901, "commitment:customer:1": 902}
}
```

`summaryId=701 + commitment:customer:0` 是不可变分析中的字符串身份。生成事务将它显式绑定数字候选 `901`；数字候选当前 `version=0`，来源客户/拜访/summary 必须一致，原引文及 UTF-16 区间必须相同。人工最终修改写在 `input.summary` 的原槽位，来源仍指向生成时的分析和材料第 2 版。采用后候选为 `status=accepted, version=1, acceptedEntityType=action_item, acceptedEntityId=1201`，正式值与前后值、操作者、原固定引用保留。槽位尾部的 `0` 不能用于猜测数据库排序。

| 状态 | 同事务严格查询 reason | 新采用反馈 |
| --- | --- | --- |
| 没有 candidateBindings、缺 key 或明确 null | candidate_binding_missing | PRECONDITION_FAILED：缺少固定身份绑定，只能暂缓核实 |
| 多个字符串 ID 绑定同一数字 ID | candidate_binding_ambiguous | PRECONDITION_FAILED：绑定存在歧义，只能暂缓核实 |
| 数字行消失、跨结果/跨客户、引文不符，或已采用目标失效 | candidate_binding_invalid | PRECONDITION_FAILED：绑定已失效，只能暂缓核实 |
| 显式身份有效但候选/核对/目标版本已变化 | null | CONFLICT：重新读取并比对 |

历史 HTTP `materialCandidates` 和原文读取仍保留旧无绑定资料的兼容投影；该读取不授予新写入身份。新结果即使部分 key 缺失也不退回文字、载荷或引文猜配。旧无绑定待办可暂缓，不能自动补绑采用；已有正式记录及固定来源仍可按历史规则读取。

`materialCandidates.items[].hasFixedBinding` 单独表示同事务严格绑定有效，不表示权限已授予。旧兼容映射可保留非空 `version`、原 `status` 和来源读取，但该标志为 false；正式宿主按此限制为暂缓，并在准备提交时再次拒绝无固定绑定的采用草案。服务端采用仍自行重验严格绑定。旧无绑定暂缓可以携带兼容行版本，但不据此改动该数字行；只记原固定结果的暂缓决定。

界面决定同时服从原操作及当前比对，最终编辑不能改写候选原操作。权限、版本和引文仍在提交事务内复核：

| 界面决定 | 必要原身份及比对条件 |
| --- | --- |
| 追加 / create | 有严格固定绑定，原操作 create、原目标 null，当前比对为可新增 |
| 补证据 / attach_evidence | 有严格固定绑定，原操作 attach_evidence、原目标与比对目标 ID 相同，来源可核实 |
| 覆盖 / update | 有严格固定绑定，真实已确认目标同承诺方、可更新，无相关待核实历史，当前支持的到期日差异；服务端复核原目标/原 existingItemId/规范内容关联。数字候选不生成 update 操作 |
| 暂缓 / defer | 原固定候选仍在；无严格绑定时仅记受控暂缓，不创建正式承诺或补造绑定 |

## 同一外层事务的调用

公开内部接口（不新增路由）：

```ts
reviewCommitmentsIn(tx: AppTransaction, actor: CustomerActor, input: CommitmentReviewInput): ReviewReceipt
readMaterialCandidatesIn(tx: AppTransaction, actor: CustomerActor, ref: VisitMaterialResultReference)
```

`ReviewReceipt`、`DecisionResult` 已导出。input 沿 `contracts/customerConfirmedCommitments.ts`：六项固定引用、`analysisVersion`、`expectedTaskVersion`、`expectedReviewToken`、`archiveSnapshotVersion`、最终 `summary` 及 `decisions[]`。`candidateVersion` 指不可变分析版本，`expectedCandidateVersion` 是数字候选的 CAS 版本；update/attach_evidence 还需真实目标 ID 和版本，update 字段必须与最终 summary 相同。

```ts
// 由 #375 持有唯一外层 SQLite immediate 写事务；所有调用必须同步。
const receipt = db.transaction(tx => {
  const existing = readMaterialCandidatesIn(tx, actor, fixedRef);
  // 先核对 existing 的已采用项，不能再将其送入 newDecisions。
  const adopted = reviewCommitmentsIn(tx, actor, {
    ...fixedRef,
    analysisVersion: 1,
    expectedTaskVersion: taskVersion,
    expectedReviewToken: reviewToken,
    archiveSnapshotVersion,
    summary: finalEditedSummary,
    decisions: [
      {candidateId: "commitment:customer:0", candidateVersion: 1,
       expectedCandidateVersion: 0, operation: "create"},
      {candidateId: "commitment:customer:1", candidateVersion: 1,
       expectedCandidateVersion: 0, operation: "defer"},
    ],
  });
  // 在同一 tx 调客户/项目 writer 并写统一回执、决定和版本。
  // 任一末端抛错必须传出，不能捕获后提交部分结果。
  return adopted;
}, {behavior: "immediate"});
```

合成回执：

```json
{"success":true,"summaryId":701,"reviewToken":"更新后的核对摘要",
 "decisions":[
   {"candidateId":"commitment:customer:0","operation":"create","extractionCandidateId":901,"version":1,"actionItemId":1201},
   {"candidateId":"commitment:customer:1","operation":"defer","extractionCandidateId":902,"version":1,"actionItemId":null}
 ]}
```

回执 `version` 是候选版本，不是 action_items 版本。正式承诺当前版本由累计读取返回。核心不会自开事务或调用模型/网络，不得串调自行提交的 HTTP 入口代替联合事务。核心仍会在传入事务中重验账号、原文与核对权、客户写权、原槽位、固定材料/引文、核对/档案/候选/目标版本。失败整笔回滚包括暂缓、summary 编辑、承诺、候选、事件及审计。

### 重放、跨入口与拒绝

同一操作者原参重放先重验当前资格和来源/客户权限，再按审计 digest 返回原回执，早于旧版本拒绝；不再写记录或事件。异参和新的过期决定按版本冲突处理。

#375 必须在自己的事务里用严格 `readMaterialCandidatesIn` 查询相同固定引用。返回 `status=accepted`、`acceptedEntityId` 时，已校验类型为 action_item 且正式项仍属于同客户；将其作为已有结果反映给用户及业务账，不再调用采用核心。不能因为换 reviewId/requestId 或改变文字而重采。直接对已采用候选送新决定将 CONFLICT；不同操作者即使参数相同也不能冒领原操作者的 digest 回执。

#375 负责统一 `reviewId/requestId/expectedReviewVersion`、规范摘要、同号异参冲突、余项及终结决定。reject/未选不传给承诺核心，不建承诺；reject/defer 仅存外层进度时由其决定账负责，不重复调用本单 defer。只有使用旧独立核对链时由本单保留 defer 审计。不要为凑枚举复制拒绝规则或新增承诺表。承诺能力无需新增结构；统一账本结构由 #382 协调整合。

## 净依赖和共享交接

| 来源 | 已继承/可依赖提交 | 净能力及接续点 |
| --- | --- | --- |
| #233 / #222 | 8083860、b28515d、753ce1b | #290/#291 已复用快照基础；余项为历史列表、详情、路由与专测，不再次引入一套快照 |
| #232 / #223 | cc7262b、5e21c63、62d90d5、02ebfdb | CandidateSource、固定候选行、精确原引文与宿主来源挂接 |
| #231 / #224 | 162ca8f、3bd6644、d4fd230、a60277e、5f60cac、3b2a86b | 同事务已确认快照、当前最终值投影、比较及宿主夹具 |
| #234 / #225 | 38fc7b8、99f8112、9632977、94ae614 | 决定/预览输出；材料合成夹具额度修正 |
| #352 | a0d94d3、fe4850e、f3e4031、eab6d78、e39d42c | 采用核心、累计/来源读取、旧入口导航、宿主提交与响应恢复；本轮提交另见 PR |

当前原分支完整 PR 仍继承前置历史。#375 应按上表消费净能力或等待依赖合入后同步，不能把整串旧分支倒灌。`ProcessRecording.tsx` 已随 #357 合入本轮最新基线，后续交 #375；`CustomerDetail.tsx` 依 #338→#355→#357→#378 后交 #379。本单通过正常 merge 接收 #357，只解决模块地图文字冲突，保留已有承诺挂载，未抢改共同宿主。

权限继承 #339 的 access/quote/project 只读适配，以及公共 `api/router.ts` 历史路由注册、历史快照 SQL/初始化测试/部署文档均为原分支历史，不在本轮新增。两处原 CI 预算差异已随 #357 进入最新目标，本 PR 不再有 CI 脚本净差异。权限文件同步保留最新 #338 的 canEditGroupChild 规则，旧名字仅别名。前置 #339 最新事务 reader 修正 10fe269 尚待权限负责人整合；#357 新版草稿修复已正常同步，仍须按新基线补组合证据。公共文件归 ARMYAMY，不自行删回原历史补丁或扩展权限。本轮新接口不依赖额外 DDL。

#375 当前 `1c151e0424edb0c2191a6d60fed209cc23587766` 尚未绑定承诺 writer，决定契约也未传承诺 operation/最终值/目标版本。本单不是联合入口完成证明；最终映射、统一账本和联合客户/项目末端失败验收归其接续，公共注册/结构归 #382。

## 验证与回退

本机仅源码和静态检查，无正式测试、构建、运行应用或连接业务库。测试定义包括：

- HTTP/合成 SQLite：最终值、采用/暂缓、五类旧版本、同进程双 HTTP 会话竞争、成功丢响应重放、撤权/跨客户、末端回执失败。
- 本轮补外层真实 tx 末端失败整笔回滚、两个兼容 HTTP 入口重放、跨入口已采用识别、四类严格绑定拒写、两个真实客户有效 ID 互换和混合逐源授权。
- 组件：请求/回执恢复、版本变化重选、存储满保留原请求、累计来源读取。
- 材料浏览器：四宽正式入口采用、模拟丢响应后刷新原参重放、累计档案/另一浏览器、追加材料后原版本来源。模型为替身，截图与实际结果绑定后续 CI。

前轮 `caa75d2` / 候选 `11ce8ba1` 的 [CI51266838240](https://github.com/ARMYAMY/fde_v2/actions/runs/51266838240)：后端 2241、组件 522 全过，类型/架构/lint/运行包/隔离VM通过；主浏览器 248 过 4 失败（全部 `tests/e2e/customer-prototype.spec.ts:45` 的旧“客户累积档案尚未接通”断言）。共享测试由 ARMYAMY 接续最小修订为累计区真实空态，保留原四宽、写入/AI请求、导航和错误断言。材料采用专项因此未执行，本单采用/累计/固定来源截图未生成，不得将同候选其他客户截图当作该专项通过。前轮 162 图摘要已核，补丁仅准备未应用；同步 #357 后的当前候选结果另记 PR。测试定义不等于通过。未覆盖真实模型质量、双进程采用竞争、#375 全域组合及真实业务验收。高风险共享接口/继承权限须非作者专项复核。未合并、未晋级、未部署。

回退用反向提交/PR，保留正式记录、事件、审计和原材料。代码回退不删除已确认值；若改用旧应用，先由维护者核对读取兼容，真实库恢复另行授权。

## 本次继续修复授权

用户核对红灯后明确要求继续修复。本轮直接适配 `tests/e2e/customer-prototype.spec.ts:45`：未采用的合成客户检查真实累计承诺空态，四宽和全部导航/来源/无AI/无写入/错误/溢出断言保留；其余共享文件分工不变。正常 merge 最新 #387 基线后不新增业务逻辑，正式结果以本次 PR 自动隔离 CI 为准，材料采用专项实际执行后再记录通过及截图。

随后处理 [P2 评审](https://github.com/ARMYAMY/fde_v2/pull/394#discussion_r5029150380)：`materialCandidates` 兼容投影及同事务严格投影均附带数字候选原有 `operation` / `targetEntityId`；正式宿主透传给处置组件。只有原操作为 `attach_evidence` 且目标 ID 与当前比对目标一致时才展示补证据。把 `create` 候选最终编辑成已有承诺的相同内容，不改变原绑定操作，界面只可暂缓；缺元数据、目标不符也不猜配。服务端仍核验原操作和固定目标，未放宽写规则。新增组件及 HTTP 合成 SQLite 回归，同时保留合法补证据回归；实际通过结果待修复提交的隔离 CI。

继续处理 [旧快照兼容映射 P2](https://github.com/ARMYAMY/fde_v2/pull/394#discussion_r5029259439)：新增上述 `hasFixedBinding`，防止仅凭兼容候选版本开放追加。正式宿主回归覆盖无固定绑定时不能准备采用、可提交暂缓；HTTP 回归验证兼容版本不变、严格采用拒绝且无写入、暂缓后原候选不变。未改变历史累计/原来源读取，也不补造旧绑定。

处理 [原补证据候选编辑为新正文 P2](https://github.com/ARMYAMY/fde_v2/pull/394#discussion_r5029330113)：比对为新增时仍须原 create/null 绑定，否则仅可暂缓；正式宿主准备 create/attach 请求时同样核对原操作与目标。HTTP 回归使用真正按 fingerprint 命中既有承诺、但生成摘要 existingItemId 为 null 的候选，验证最终编辑新正文后不能 create，暂缓保留原 attach_evidence 绑定且不新增承诺/事件；组件覆盖同一显示场景。

[处置资格补充范围](https://github.com/ARMYAMY/fde_v2/issues/352#issuecomment-7984437689)同时核对只读比对与正式写规则：既有 `normalizeActionItemContent` 原样移入上述纯业务文件，`api/services/candidateDedupe.ts` 保留原名兼容重导出，指纹与旧数据语义不变。应用与界面共用 `matchesCommitmentUpdateTarget`，日期使用原有 `validCommitmentDate` 校验原值，不按展示用 NFC 或 trim 放行。无关联的 Unicode 等价正文及带空白日期仅可暂缓；明确原目标的合法日期覆盖保留。专属组件及 HTTP 回归验证拒绝无写入和暂缓无新增承诺/事件；只读比较与预览适配器未改。

最新基线 #395 已由正常 merge 同步，保留主控浏览器分片及实际用例清单校验，CI 文件对该目标无净差异。材料专项仅在第一路执行一次；最终证据需核对两路完整计划及材料专项，旧单路中止结果不替代当前候选。

`ed2e319` 的两路浏览器及材料专项已真实通过，但切换到移动宽度后立即截图会捕获侧栏滑出动画中间帧，部分截图还未滚到成功回执。专属 E2E 改为使用真实关闭控件并只读等待侧栏完全移出视口，再滚到成功回执/累计区截图；不隐藏 DOM、修改 CSS、增加固定延时或放宽原断言。新候选的结果与截图另由对应隔离 CI 核验。

`95f6c71` 的 CI51280977117 后端 2250、组件 555、主浏览器 255 项通过，材料专项 6 过 1 失败：丢响应刷新后的成功回执未出现，采用/累计/固定来源新图尚未到达。已确认用例只等请求开始时就显示的 pending 按钮，存在首次 POST 尚未完成便 reload 的时序缺口；本次失败报告缺少响应/DOM，不能单凭超时断定该轮具体动态原因。补丁要求真实 tRPC 成功回执后才注入首笔断网，等客户端失败反馈、重试可用且已捕获一笔后再刷新；每笔序号在 await 前固定。保留原参重放、两笔及成功断言，失败时保留有界响应/页面证据。产品重放、CI 时限、零重试和服务端规则均未改；新候选验证另记。

CI51283831010对2d9c7b8/base3ffb954已完整通过：9项适用成功、发布跳过；后端2250、组件555、主浏览器255及材料7全过，203图bytes/SHA核验，移动回执/累计及原版本来源已亲看。最终核远端时#378刚合入，故继续正常merge最新fe3809e；原累计挂载自动保留在新archive插槽，仅解决共享测试冲突并适配新增读错用例的同类旧占位断言，保留#378全部行为检查。[最小同步登记](https://github.com/ARMYAMY/fde_v2/issues/352#issuecomment-7985438031)。最新组合的结果仍绑定后续CI，不把旧绿灯代替新组合。

同步后的[历史待核实覆盖 P2](https://github.com/ARMYAMY/fde_v2/pull/394#discussion_r5029798489)按现有服务端规则处理：即使存在明确已确认目标，相关待核实历史非空时日期覆盖仍只可暂缓；保留只读比对和合法补证据例外，不放宽服务端。组件及正式 HTTP/SQLite 同时覆盖拒绝更新/暂缓无正式写入，以及同一历史条件下允许仅补证据且不改历史项的正例。新增回归通过情况以修复提交的隔离 CI 为准。
