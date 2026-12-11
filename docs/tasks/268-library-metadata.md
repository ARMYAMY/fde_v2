#268开工：负责人Lxyand1，用户明确授权依赖未合入分支先实施，本轮推送和草稿PR前另报用户批准。独立分支codex/lxyand1-268-library-metadata，worktree E:/FDE project station/worktrees/issue-268/fde_v2，固定已推基线6fbe4e044ed470046918e176ea2374cb0c7ac8fd（PR281，codex/lxyand1-274-library-upload），与275/276一致。依赖组合CI48487577766成功，复审为技术无阻塞待人工及依赖顺序确认，不称已合入。

本轮功能开发需同步按本文整理架构，要求持续生效：C:/Users/Lxyand/Downloads/功能开发随同架构重构-Codex执行要求.md，用户最新AGENTS已完整重申。

范围：现有Library读取/重命名/阶段入口；projectMemory.listSources/updateSourceMetadata迁至api/application/project/libraryMetadata.ts及db/repositories/project/libraryMetadata.ts；新增domain/project/libraryMetadata.ts纯名称/分类规则和contracts/libraryMetadata.ts输入，Library.tsx局部接入并保留270仓库区，LibraryData阶段统一。复用sourceDocuments.materialStage/version/archivedAt与writeMemoryChange，无schema、迁移、初始化或公共CI调整。

规则：同项目全部未archived资料判重，排除自身；trim首尾空白、大小写不敏感，内部空白保留。名称最大200，拒绝空白/控制字符/路径非法字符/末尾点；真实扩展名保留，不能改成另一格式。下载保留originalFileName，由276负责。阶段沿用274 libraryStages含其他，旧null归其他。列表无分页，搜索仅展示文件名，按occurredAt降序/id降序；所有分类数量基于同一个完整有效集合。旧本地资料保留且单独说明，不混入服务端共享数量，不静默迁移/上传/删除，不让本地stage/deleted/purged遮盖服务端。

并行：275唯一改上传应用/仓储/路由幂等，消费本单纯名称规则及已有materialStage；276独占下载，268不动其函数。268唯一改本单元数据应用/仓储、projectMemory两个入口和Library编辑/列表块。独立回归覆盖跨账号/跨项目、非法名称阶段、同名/自身、字段不变、冲突、回滚、丢响应回读、分类计数/搜索、旧本地隔离及下载原名契约。正式测试/构建只隔离CI，未推送前仅静态检查；后续获准草稿PR暂指向274实际分支。回退保留原件及已保存元数据，代码反向提交，不删除数据。

本地实现补充：编辑弹窗主体移至 src/features/project/library/LibraryMetadataEditor.tsx，旧页只局部挂载，保留确认样式和仓库区域；原 ProjectMemoryPanel 的 summary/occurredAt 请求兼容。资料或项目任一版本过期拒绝；丢响应只核对当前字段与输入是否一致，不宣称持有独立操作回执，发生后续变化时保持草稿并要求显式回读。对归档对象拒绝更新；后续回收规则在唯一仓储有效集合处接入。完整回执/批次上传由275负责，不循环依赖。

共享名称规则独立本地提交 a8708a59cd126b0aa58b856995f6e232c1fd9b54 已由275通过普通merge带入，275反馈已接上传规范与含originalFileName的同名键。276确认原下载名不随展示名称变化。双方未推送/正式测试，不记联合验收完成。模块卡、模块地图和tests说明仅末尾追加本单段落。

本地收尾：范围门禁仅运行skip-check/skip-build/tests=skip，检查13个未提交文件无越界或冲突标记（共享纯规则已单独提交）；完整基线差异git diff --check通过。新增5项HTTP/SQLite及2个尺寸浏览器组合用例尚未执行，类型、架构自动检查及构建也未运行。后续获准推送/草稿PR后，用既有隔离CI验证；依赖目标和草稿可能不触发默认工作流，需核对现有手工入口绑定实际head，或待依赖合入后转dev验证候选，不改公共CI、不将跳过视为通过。
