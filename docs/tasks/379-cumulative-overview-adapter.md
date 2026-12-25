# 客户累计概览适配协作增量（#379）

Refs #379。刘丽霞 / Leoooolily 协作，BostadenGit 保留累计契约、写入/读取及正式宿主整合主责；#382 共享建库与注册由 ARMYAMY 整合。

## 本期范围

新增 [cumulativeOverviewModel](../../src/features/customer/cumulativeOverviewModel.ts) 和 [专属单测](../../tests/unit/cumulativeOverviewModel.test.ts)，放在交互层 features/customer，只将权威快照映射成原版块可消费的纯文本条目。使用现有 [KnowledgeSnapshot](../../contracts/customerKnowledge.ts) 的纯类型，无运行时服务端依赖，无新写入规则或持久化。没有迁移旧逻辑，不改公共契约、组件、路由、初始化、依赖或 CI。

正式页面仍是 CustomerDetail → CustomerOverview → customerOverviewModel（单次沟通资料）。本适配尚未挂载；本 PR 是协作增量，不能据此认定累计概览或 #379 完成。不新增另一张通用累计列表。

## 映射及状态

条目保留 fieldKey/itemId/revision/value/sourceRefs；key 是 customerGroupId、fieldKey、itemId 的 JSON 元组，不含修订号或数组下标。sourceRefs 保留固定 visitId/batchId/version，不以最新材料替换；snapshotVersion 与 singleton deletedSlots 也保留，后者不视为所有删除项清单。

| 快照字段 | 输出 sections | 原版块与边界 |
| --- | --- | --- |
| overview | summary | 客户总览纯文本，单例 main |
| profile | profile | 完整画像纯文本，单例 main；不推断当前推进或主档子字段 |
| need | needs | 需求条目；现契约标签“核心诉求”，与原型 brief.need 的最终等价及分组仍待 #379 确认 |
| pain | businessPains | 业务痛点；不接 risk、不自动关联场景 |
| poc | scenes | 场景纯文本，不解析 name/goal/criteria |
| contact | contacts | 联系人纯文本，不拆姓名/角色、不用同名匹配、不接 attitude |
| talk | talkTracks | 沟通参考，当前原组件没有专属区域，待整合 |

workflow、statements、procurement、nextActions 均返回 unsupported，表示契约缺失；不能把它们当空值覆盖旧累计数据。联系人结构与表态、采购及独立下一步行动须分别确认，承诺仍沿用 #352 的正式档案。

未连接、加载、失败均没有 sections；异客户快照返回 error，不暴露其内容与来源。ready/empty 均是读取成功，empty 仅表示没有可见的已确认条目，不证明数据库内无记录。各已支持版块分别给出 ready/empty，未支持字段始终可辨。

输入必须是完整已确认快照，不能传本次采用的差量。只更新选定字段、未选/未涉及/暂缓保留旧值，均由权威 writer 和完整快照保证。适配器按服务端顺序保留项，不按内容/姓名合并，不把上次缓存补回缺项；缺项可能是删除或来源撤权。输出的来源、条目和删除槽与输入分离，不修改原快照或单次会议分析。

宿主每次应消费实际读取状态与返回项，不单凭 snapshotVersion 复用旧投影；当前权威版本哈希未必随来源资格过滤改变。用户/客户切换的查询隔离和撤权刷新仍归正式宿主验证。

## 接线前必须完成

1. #382 完成结构安装、升级和受保护查询注册；#375/#379 接通正式采用/回读并确认字段及分组，明确批准只读与原文资格边界。当前读取使用 canEditGroupChild，本适配不扩大权限。
2. #409/PR410 在 knowledgeSnapshot 返回前应用客户展示匿名投影。本适配仅消费已投影值，不做姓名解析或恢复。基线未包含 #410，当前无新增宿主暴露路径；接线前需组合验证，不能把原始内部快照直接接到展示。
3. CustomerOverview 的最小共享区域与唯一修改人须由统筹安排；联系人、POC 保持纯文本，不能强塞现有结构字段。来源入口使用现有受保护读取，不以固定数字引用视为原文访问授权。
4. 正式宿主经合成“两次拜访＋补录＋人工更新”验采用、未选保留、刷新/跨会话回读、冲突、幂等、回滚、撤权、匿名和四档布局。内部投影单测不替代这些验收。

## 验证与恢复

本机只静态核对和 git diff --check，不运行测试、应用、数据库、端口、构建或模型。专属单测位于现有 vitest.ci.config.ts 的 tests/unit 自动发现范围，正式结果只认 GitHub 隔离 CI 的对应 head/base/候选。

开工基线：c3d3167ba217cbda0a4b74d4bbdd3ee5886d74b6。PR375 核对 bf6f7f059dd02907c68f9a0376d6ab9bb369d981，PR391 核对 f78aa81ec2cfa62a04a7656bb12bc55a1a1e2a21；未收到原负责人对新增映射的确认。后续真实提交、CI 与评审状态以本 PR 正文及工作区 379开发交接.md 为准，不沿用其他分支绿灯。

回退为撤回本期新增模块/测试/文档的提交；未接线、无持久化或配置变化，不需数据回退。没有合并、main 晋级、部署或真实数据操作。

本轮功能开发需同步按“功能开发随同架构重构-Codex执行要求.md”整理架构，要求持续生效；共享宿主和权威应用/仓储的剩余工作仍由原负责人按同一规则接续。
