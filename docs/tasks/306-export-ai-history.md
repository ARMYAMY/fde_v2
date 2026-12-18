# 项目导出中的 AI 整理历史

[项目模块](../architecture/modules/project.md) · [Issue #306](https://github.com/ARMYAMY/fde_v2/issues/306)

## 读取链路

正式项目勾选历史后，[现有导出入口](../../src/components/project/fusion/exportProject.ts)从 [projectMemory.exportAiHistory](../../api/routers/projectMemoryAiProcedures.ts) 读取一次正文。原有汇总和 07 文件使用同一正文。独立浏览器样例继续使用本地历史。正式项目不合并浏览器草稿或缓存，也不按本地批次号跳过服务端候选。

#303 管理默认关闭、可单选及公共清单和快照。#304、#305 的新服务端下载入口仅在勾选时调用 [getExportHistoryBody](../../api/application/project/exportAiHistory.ts)，传受信任的登录操作者和包含 projectId、history 的执行参数。返回正文不含章节标题，空集合返回“暂无记录”，读取错误中止下载。新入口覆盖两种格式后，可一起清理旧下载适配。

[只读仓储](../../db/repositories/project/exportAiHistory.ts)在同一 SQLite 事务读取账号、项目范围、有效成员和历史。应用层复用 AI 开关、试点受众及可编辑权限。原文件权限不能单独授予历史访问权。仅查询同项目已采用和未采用的候选，按候选 ID 降序逐页读取，批次按创建时间、ID 降序输出，跨页保留单一批次标题。批次、来源和人员均不通过业务对象反查。

## 已存字段和限制

- [正文映射](../../domain/project/exportAiHistory.ts)只读取九类建议各自的业务字段，模型和用户文本逐行缩进。证据、原件、内部参数、链接及未知 JSON 字段不进入正文。
- 同项目资料名和人员名都是当前登记值。回收后沿用已处理队列，资料名标记“来源已归档”，保留已存审核结果。正常彻底删除会[检查引用](../../db/repositories/project/libraryPurgeReferences.ts)。来源缺失、跨项目或候选载荷与来源不一致时排除相关候选。
- [采用和关联证据](../../db/repositories/project-ai/reviewRepository.ts)会更新候选内容，无法单独还原原始建议，也无法判断是否经过修改。仅关联证据的确认内容不代表目标业务记录被改写。未采用时保留原建议和已有拒绝原因。独立备注、原始版本及历史名称快照如需补存应另立任务。
- 不发起任务、模型请求或写入。回退时一并撤回本次调用和适配，保持数据库、历史和审计不变。

## 验证入口

[字段测试](../../tests/unit/projectExportAiHistory.test.ts)、[隔离数据库测试](../../tests/integration/projectExportAiHistory.test.ts)、[人工审核后浏览器下载](../../tests/e2e/projects.spec.ts)及[跨账号文件对照](../../tests/support/exportAiHistory.ts)使用合成数据。实际 CI 与后续新接口联合验收按候选分别登记。
