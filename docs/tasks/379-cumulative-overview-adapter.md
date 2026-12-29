# 客户累计概览适配协作增量（#379）

Refs #379。刘丽霞 / Leoooolily 协作，BostadenGit 保留累计契约、写入/读取及正式宿主整合主责；#382 共享建库与注册由 ARMYAMY 整合。

## 本期范围

新增 [cumulativeOverviewModel](../../src/features/customer/cumulativeOverviewModel.ts) 和 [专属单测](../../tests/unit/cumulativeOverviewModel.test.ts)，放在交互层 features/customer，只将权威快照映射成原版块可消费的纯文本条目。使用现有 [KnowledgeSnapshot](../../contracts/customerKnowledge.ts) 的纯类型，无运行时服务端依赖，无新写入规则或持久化。旧单访逻辑保持兼容；12月29日按原负责人释放区域接入概览组件/对应模型/局部CSS，不改公共契约、宿主路由、初始化、依赖或CI。

正式页面仍是 CustomerDetail → CustomerOverview → customerOverviewModel（单次沟通资料）。本期已将累计模型接入CustomerOverview各原版块，CustomerDetail尚待原负责人传入正式快照；本 PR 是协作增量，不能据此认定累计概览或 #379 完成。不新增另一张通用累计列表。

## 映射及状态

条目保留 fieldKey/itemId/revision/value/sourceRefs；key 是 customerGroupId、fieldKey、itemId 的 JSON 元组，不含修订号或数组下标。sourceRefs 保留固定 visitId/batchId/version，不以最新材料替换；snapshotVersion 与 singleton deletedSlots 也保留，后者不视为所有删除项清单。

| 快照字段 | 输出 sections | 原版块与边界 |
| --- | --- | --- |
| overview | summary | 客户总览纯文本，单例 main |
| profile | profile | 完整画像纯文本，单例 main；不推断当前推进或主档子字段 |
| need | needs | 核心诉求纯文本（12月29日由原负责人确认）；结构分组仍待 #379 |
| pain | businessPains | 业务痛点；不接 risk、不自动关联场景 |
| poc | scenes | 场景纯文本，不解析 name/goal/criteria |
| contact | contacts | 联系人纯文本，不拆姓名/角色、不用同名匹配、不接 attitude |
| talk | talkTracks | 沟通参考，12月29日已在概览主栏明确位置展示 |

workflow、statements、procurement、nextActions 均返回 unsupported，表示契约缺失；不能把它们当空值覆盖旧累计数据。联系人结构与表态、采购及独立下一步行动须分别确认，承诺仍沿用 #352 的正式档案。

未连接、加载、失败均没有 sections；异客户快照返回 error，不暴露其内容与来源。ready/empty 均是读取成功，empty 仅表示没有可见的已确认条目，不证明数据库内无记录。各已支持版块分别给出 ready/empty，未支持字段始终可辨。

输入必须是完整已确认快照，不能传本次采用的差量。只更新选定字段、未选/未涉及/暂缓保留旧值，均由权威 writer 和完整快照保证。适配器按服务端顺序保留项，不按内容/姓名合并，不把上次缓存补回缺项；缺项可能是删除或来源撤权。输出的来源、条目和删除槽与输入分离，不修改原快照或单次会议分析。

宿主每次应消费实际读取状态与返回项，不单凭 snapshotVersion 复用旧投影；当前权威版本哈希未必随来源资格过滤改变。用户/客户切换的查询隔离和撤权刷新仍归正式宿主验证。

## 接线前必须完成

1. #382 完成结构安装、升级和受保护查询注册；#375/#379 接通正式采用/回读并确认字段及分组，明确批准只读与原文资格边界。当前读取使用 canEditGroupChild，本适配不扩大权限。
2. #409/PR410 在 knowledgeSnapshot 返回前应用客户展示匿名投影。本适配仅消费已投影值，不做姓名解析或恢复。本期正常merge的基线4899c9e已包含#410，权威读取响应应用匿名投影；宿主接线仍需组合验证，不能把原始内部快照直接接到展示。
3. CustomerOverview/component model/CSS已由原负责人明确释放给Leoooolily；CustomerDetail/ProcessRecording仍由BostadenGit整合；联系人、POC 保持纯文本，不能强塞现有结构字段。来源入口使用现有受保护读取，不以固定数字引用视为原文访问授权。
4. 正式宿主经合成“两次拜访＋补录＋人工更新”验采用、未选保留、刷新/跨会话回读、冲突、幂等、回滚、撤权、匿名和四档布局。内部投影单测不替代这些验收。

## 验证与恢复

本机只静态核对和 git diff --check，不运行测试、应用、数据库、端口、构建或模型。专属单测位于现有 vitest.ci.config.ts 的 tests/unit 自动发现范围，正式结果只认 GitHub 隔离 CI 的对应 head/base/候选。

原12月25日开工基线c3d3167ba217cbda0a4b74d4bbdd3ee5886d74b6；本轮12月29日正常同步4899c9e02fdcf611cf1255e74d2d11e7723a045c，新增范围已按下述原负责人说明释放。现场核对PR375@c298d0a04934d2a577f8db16a64d080569d5badf为Ready但未合并、PR425@161d072499e23021283757fe36e914110688e54b仍Draft。后续真实提交、CI与评审状态以本PR正文及工作区379开发交接.md最新一节为准，不沿用其他分支绿灯。

回退为通过后续提交撤回本PR业务差异并保留目标同步历史；不回退整份基线。正式宿主未接线、无持久化或配置变化，不需数据回退。没有合并PR、main晋级、部署或真实数据操作。

本轮功能开发需同步按“功能开发随同架构重构-Codex执行要求.md”整理架构，要求持续生效；共享宿主和权威应用/仓储的剩余工作仍由原负责人按同一规则接续。


## 2026-12-29 已释放组件接入

原负责人[明确区域与字段映射](https://github.com/ARMYAMY/fde_v2/issues/379#issuecomment-8171809976)后，沿原PR412/任务分支正常merge最新dev-architecture `4899c9e02fdcf611cf1255e74d2d11e7723a045c`，合并提交`ab7a85054eb44b74efe3489a537694cf818ca888`，无冲突。用户选择先推进业务与评审，暂不改共享文件。CustomerDetail、ProcessRecording、权威Source/writer/仓储和公共注册保持原唯一修改人；本期没有接管这些区域。

新增入口 `customerCumulativeOverviewModel(customerGroupId: number, read: CumulativeOverviewRead): CustomerOverviewModel` 直接调用本期纯适配。`CustomerOverviewModel.cumulative` 存在时组件只消费累计投影，忽略旧单访值及其moduleStatus；read为失败、加载、未连接或成功空也不回落旧visit。旧 `customerOverviewModel(visit, modules)` 和必传model组件调用保持原语义。

总览/画像、核心诉求/痛点、原样匿名联系人、POC纯文本和沟通参考放回各明确位置。每条稳定key不含修订号，保留可见revision、可展开固定来源和snapshotVersion；不造可点击但无授权的原文链接。当前推进、人物/场景结构与表态、采购继续缺契约；独立下一步行动不使用承诺充当，archive插槽持续独立。

`overviewEditor?: ReactNode` 是累计总览正文替换区：提供真实节点后不重复渲染overview.value，外层保留revision/来源；未提供或布尔条件false时仍读正文，不新增写权限。该slot与PR425没有import关系，不建立悬空依赖。

临时loading/error时同客户的编辑slot隐藏但不卸载，恢复后继续同一实例，避免丢失失败输入/请求号。宿主负责真实撤权/actor或客户切换时移除不可读slot和隔离编辑会话；隐藏不代替撤权。正式保存、receipt恢复和人工Source尚未实现，不把该slot视为可保存功能。宿主最小形式：

```tsx
<CustomerOverview
  model={customerCumulativeOverviewModel(customerGroupId, read)}
  archive={existingCommitmentArchive}
  overviewEditor={authorizedOverviewEditor}
  onOpenMeeting={openSelectedMeeting}
  onOpenMaterials={openCumulativeMaterials}
/>
```

`read`须由真实查询的当前状态构造：fetching→loading，error→error，有成功data→ready（完整已确认且已匿名响应），未连接→not-connected。读取优先判断状态，不把查询残留旧data当成功；查询按actor/customer隔离，每次重新投影，不仅按snapshotVersion缓存。“查看依据”回调须指向累计来源的已授权入口，不能沿用最近单访当累计依据。固定来源只有只读编号，不授予原文权。编辑器create资格不能从可见空items推断。

本轮按Modern Web Guidance的html/accordion/accessibility指导使用原生details/summary、单一status/alert、React文本转义、focus-visible和24px来源命中区，沿用现有容器查询、pre-wrap/anywhere；未新增依赖或动画。原组件8个既有测试实例与本单11单测保留，新增组件及映射回归由现有隔离CI发现。旧根目录 tests/customerOverviewModel.test.ts 不在当前发现范围，其3原实例原样保留；本轮新helper断言放本单tests/unit中，不改公共CI来消除缺口。

正式宿主/两访采用＋补录＋人工更新、撤权/匿名及四档累计视觉，仍待#391安装与查询注册、#375正式快照传入及人工接口组合。本期组件断言或旧正式路径截图不能替代这些证据。PR保持Draft；当前HEAD与实测状态以PR正文和工作区379开发交接.md最新一节为准。
