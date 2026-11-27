# 项目管理模块

负责商机／项目列表与详情、成员、阶段、状态和基础信息；资料／AI、需求计划和交付属于关联子模块，修改时分别核对。主要维护人、替补检查人：待团队指定。

## 当前入口与后续样板

本卡当前事实来自固定 `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`。本提交只建文档，业务样板是独立后续 PR；该 PR 合入后应更新此表的实际状态。

| 职责 | 当前路径 | 后续样板目标与状态 |
| --- | --- | --- |
| 页面 | [ProjectList](../../../src/pages/ProjectList.tsx)、[ProjectOverview](../../../src/pages/ProjectOverview.tsx) | 现有页面保持兼容；首轮不重写 UI 或全部 Tab |
| 接口 | [project router](../../../api/routers/project.ts)、[路由注册](../../../api/router.ts) | 保留输入、输出、特性开关和错误语义，读取聚合委托应用用例 |
| 纯权限规则 | [projectPolicy](../../../api/services/projectPolicy.ts) | 待样板 PR 提取至 domain/project/access.ts；旧路径兼容重导出，不复制第二份逻辑 |
| 读取用例 | project router 中的详情聚合 | 待样板 PR 提取至 api/application/project/readProject.ts；未合入前仍按旧入口定位 |
| 数据读取 | [projectRepository](../../../api/repositories/projectRepository.ts)、[accessScope](../../../api/repositories/accessScope.ts) | SQL 范围、分页及关联保持；首轮不改表结构 |
| 业务写入 | [projectService](../../../api/services/projectService.ts)、[Outbox](../../../api/services/domainOutbox.ts) | 保持事务、version、审计、历史和事件，写入重构另按 B 范围确认 |
| 约定 | [contracts/project.ts](../../../contracts/project.ts) | schema 与业务规则分工，不改权限和公共协议 |

目标路径尚未在本提交落地，因此不设指向不存在文件的链接。先在任务 PR 核对真实提取路径和兼容出口，再更新此卡。

## 数据、权限和调用方

项目读取至少关联 projects、projectMembers、customerGroups、users、stages；列表还展示 nextAction，概览计数关联需求、计划、资料、风险等板块。数据结构见 [db/schema.ts](../../../db/schema.ts)，连接见 [connection](../../../api/queries/connection.ts)。不能把“项目页面”理解成只依赖一个表。

列表和详情使用 SQL 访问范围；abilities 与写入使用纯权限规则，两者需按合法数据和角色矩阵联合验证。保持 internal／restricted／confidential、负责人、成员、观察者和管理员的既有含义，不在架构移动中重新定义权限。

调用方包括项目页面、资料权限、计划、AI 审核、交付，以及报价／合同的项目关联。修改共享规则或读取结果时，应查这些调用方。frontend 对 AppRouter 的纯类型导入不是后端运行时代码，但仍需遵守浏览器边界检查。

现有 AppShell 会额外请求客户、待办、管理员计数和特性开关；ProjectOverview 会组合资料、AI、计划和交付组件。首轮聚焦登录后列表／基础详情读取，其他能力保留原实现，不通过删除既有接口来得到小骨架。

## 验证与禁止事项

- [projectPolicy.test.ts](../../../api/services/projectPolicy.test.ts)：访问级别、成员和观察者规则。
- [authHttp.test.ts](../../../tests/integration/authHttp.test.ts)：真实 HTTP 权限、越权拒绝、业务写入与审计／Outbox 一致性。
- [projects.spec.ts](../../../tests/e2e/projects.spec.ts)、[project-create.spec.ts](../../../tests/e2e/project-create.spec.ts)：现有项目和创建浏览器路径。
- 后续涉及任务和恢复时，补 [concurrencyRecovery](../../../tests/integration/concurrencyRecovery.test.ts)、[projectRecovery](../../../tests/integration/projectRecovery.test.ts) 的适用范围。

本轮文档没有运行这些测试。后续正式 CI 使用独立合成库，覆盖未登录、无关用户、允许角色、非法编号、分页／过滤及列表详情口径，记录实际来源、目标和被测候选 SHA。

禁止跳过服务端权限、仅隐藏按钮代替授权、删审计／Outbox 来降低依赖，或把当前主库用于“只读”验证。连接本身含 WAL 与结构自愈；调用 API 读取不等于数据库绝对无写入。业务写入、真实附件和模型副作用另按任务范围验证。
