# #304 按选择导出服务端 Markdown

开发基线为 `04a2ff5dd334f1ee4c310f163c07baa3bf3ca34b`。依赖 #303 清单及入口和 #306 的服务端历史读取。集成分支、PR 候选、CI 结果和业务验收分别以 [#304](https://github.com/ARMYAMY/fde_v2/issues/304) 记录为准。

## 从页面到下载

- 项目模块的 [导出弹窗](../../src/components/project/fusion/ProjectExport.tsx) 使用 #303 的选择契约和快照。真实项目的 Markdown 由 [格式分派](../../src/features/project/export/download.ts) 调用 [downloadMarkdown](../../src/features/project/export/downloadMarkdown.ts)，不再合并浏览器本地草稿。独立浏览器样例沿用旧路径。
- [POST /api/project-export/markdown](../../api/routes/projectExportMarkdown.ts) 校验登录、同源、格式和契约。应用层 [prepareMarkdown](../../api/application/project/downloadMarkdown.ts) 先调用 [requireExportInventory](../../api/application/project/exportInventory.ts)，只在勾选历史时调用 #306。文件完整编码后、发送前再读会话并复核同一清单。权限丢失、快照冲突或读取失败均不下发附件。客户端拒收重定向、错误页、空文件及可检测的截断响应。
- [清单仓储](../../db/repositories/project/exportInventory.ts) 在授权事务内按项目读有效资料。[展示信息查询](../../db/repositories/project/exportDisplay.ts) 仅解析项目客户、阶段和从这些记录取得的人员 ID。保留已退出人员在历史分配上的显示名，项目成员名单仍只列当前成员。无需 schema 迁移、文件系统或写事务。
- [buildProjectSections](../../api/application/project/exportMarkdown.ts) 输出必要基本信息、按公共清单排序的选中章节和可选历史。计划按七阶段的已完成需求比例计算，取消任务不计入活跃任务，需求下列明任务，未归属任务单列。时间戳以 UTC 表示，任务日期保留业务日期。资料库仅列元数据，原件登记不代表已读到文件。无权限的绑定由清单过滤。
- [纯规则](../../domain/project/exportMarkdown.ts) 转义正文、处理换行、计算需求状态和相对图片引用。纯 Markdown 仅展示图片名。#305 使用同一正文和 renderProjectMarkdown，只有 ZIP 勾选图片且提供对应路径时才插入相对引用。历史正文的转义和可见范围归 #306。

## 隔离验证和回退

- [单元测试](../../tests/unit/exportMarkdown.test.ts) 覆盖特殊字符、长文本、图片路径、任务状态和客户端拒收。
- [HTTP 集成](../../tests/integration/exportMarkdown.test.ts) 使用临时 SQLite、合成账号和真实清单，覆盖章节顺序、部分选择、人员和阶段、更新与回收、跨项目、撤权、故障和 ZIP 正文复用。
- [浏览器用例](../../tests/e2e/export-markdown.spec.ts) 核对桌面与手机选章、文件名及服务端响应与下载字节。另有资料回收与恢复用例校验旧记录排除。
- 回退只撤销本单格式分派、路由及专属实现。若 #303/#305 已依赖展示查询或章节函数，需保留相应公共能力并在组合候选复验。无需恢复业务数据，不涉及部署。

## 评审后补验

[PR #308 评审](https://github.com/ARMYAMY/fde_v2/pull/308#pullrequestreview-6324721186) 要求在新下载入口验证非空、多批历史。原历史读取用例与空集合用例继续保留。

- [合成数据](../../tests/support/exportHistoryBatches.ts) 在隔离库先写近期批次、再写早期批次，覆盖已采用、未采用、待审核和已归档来源。浏览器使用独立的受限项目，原有夹具编号不变。没有模型调用或原件访问。
- [HTTP 用例](../../tests/integration/exportMarkdown.test.ts) 由两个成员分别取得清单快照，实际 POST 下载历史单选、概览合选以及仅概览三份文件。核对批次顺序、建议 ID、审核人和归档标记，比较两账号输出，确认未审核内容、来源原文及引文不外泄。另测其他项目增加批次、本项目审核更新、账号互换及过期快照。
- [浏览器用例](../../tests/e2e/export-markdown.spec.ts) 检查真实 Markdown 请求与下载。第一账号单选历史，第二账号合选概览和历史、再勾选后取消历史，核对预览、请求选择和三份文件的正文关系。
- ZIP 由 #305 使用同一数据在 [PR #309](https://github.com/ARMYAMY/fde_v2/pull/309) 核对。两格式实际下载的联合结果单独登记。正式合入、合入后候选验证、非作者批准和业务验收以各自记录为准。
