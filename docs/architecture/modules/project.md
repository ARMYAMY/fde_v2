# 项目管理模块

负责商机／项目列表与详情、成员、阶段、状态和基础信息；资料／AI、需求计划和交付属于关联子模块，修改时分别核对。主要维护人、替补检查人：待团队指定。

## 当前候选已实现的入口

首次盘点基于 `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`；下表记录 [PR #114](https://github.com/ARMYAMY/fde_v2/pull/114) 的实际实现范围，其工程基础依赖见 [PR #113](https://github.com/ARMYAMY/fde_v2/pull/113)。最新候选的远程 CI、评审、审批例外及合入状态统一查对应 PR，不在模块卡缓存临时状态。源码已实现不等于完成业务验收。

| 职责 | 本候选实际路径 | 实现与验证状态 |
| --- | --- | --- |
| 页面 | [ProjectList](../../../src/pages/ProjectList.tsx)、[ProjectOverview](../../../src/pages/ProjectOverview.tsx) | 保留原页面与登录入口；本候选未重构登录、UI 或全部 Tab |
| 接口 | [project router](../../../api/routers/project.ts)、[路由注册](../../../api/router.ts) | 读取委托应用用例；router 继续负责 schema、protectedQuery、特性开关及 NOT_FOUND 错误转换 |
| 纯权限规则 | [domain/project/access.ts](../../../domain/project/access.ts) | 已提取为单一权威实现，角色与访问语义保持；旧 [projectPolicy](../../../api/services/projectPolicy.ts) 只兼容重导出 |
| 读取用例 | [api/application/project/readProject.ts](../../../api/application/project/readProject.ts) | 承接列表、可选成员、详情、概览四个读取用例，正式运行验证记录见 PR #114 |
| 数据读取 | [projectRepository](../../../api/repositories/projectRepository.ts)、[accessScope](../../../api/repositories/accessScope.ts) | SQL 范围、分页及关联保持；首轮不改表结构 |
| 业务写入 | [projectService](../../../api/services/projectService.ts)、[Outbox](../../../api/services/domainOutbox.ts) | 保持事务、version、审计、历史和事件，写入重构另按 B 范围确认 |
| 约定 | [contracts/project.ts](../../../contracts/project.ts) | schema 与业务规则分工，不改权限和公共协议 |

当前读取路径为：原页面 → project router → readProject 应用用例 → 项目 repository／SQL 范围，应用用例调用 domain 的权限规则。列表用例为 listReadableProjects，可选成员为 listProjectMemberOptions；readProjectDetail 先获取受范围限制的项目，未获准时返回 null，不继续查询成员／历史；readProjectOverview 在已获准详情之后查询统计。router 将空结果转换为原有 NOT_FOUND 响应。

旧 projectPolicy 入口供既有调用方及测试继续引用，不保存第二份规则。后续确认剩余调用方和适用回归后再评审清理，不在本候选自动删除兼容文件。数据仓储和业务写入仍沿用原路径；本次不是全模块六层迁移完成。

## 数据、权限和调用方

项目读取至少关联 projects、projectMembers、customerGroups、users、stages；列表还展示 nextAction，概览计数关联需求、计划、资料、风险等板块。数据结构见 [db/schema.ts](../../../db/schema.ts)，连接见 [connection](../../../api/queries/connection.ts)。不能把“项目页面”理解成只依赖一个表。

列表和详情使用 SQL 访问范围；abilities 与写入使用 domain 纯权限规则，两者需按合法数据和角色矩阵联合验证。保持 internal／restricted／confidential、负责人、成员、观察者和管理员的既有含义，不在架构移动中重新定义权限。

调用方包括项目页面、资料权限、计划、AI 审核、交付，以及报价／合同的项目关联。修改共享规则或读取结果时，应查这些调用方。frontend 对 AppRouter 的纯类型导入不是后端运行时代码，但仍需遵守浏览器边界检查。

现有 AppShell 会额外请求客户、待办、管理员计数和特性开关；ProjectOverview 会组合资料、AI、计划和交付组件。首轮聚焦登录后列表／基础详情读取，其他能力保留原实现，不通过删除既有接口来得到小骨架。

## 验证与禁止事项

- [projectPolicy.test.ts](../../../api/services/projectPolicy.test.ts)：继续通过旧兼容入口验证 domain 权威实现的访问级别、成员和观察者规则。
- [authHttp.test.ts](../../../tests/integration/authHttp.test.ts)：保留原 HTTP 权限和事务用例，新增项目读取兼容场景；按三个访问级别展开，加上非零跨项目聚合、过滤分页和匿名／非法编号／缺失项目边界，共定义六项读取场景，不代表本轮已执行通过。
- [projects.spec.ts](../../../tests/e2e/projects.spec.ts)、[project-create.spec.ts](../../../tests/e2e/project-create.spec.ts)：现有项目和创建浏览器路径。
- 后续涉及任务和恢复时，补 [concurrencyRecovery](../../../tests/integration/concurrencyRecovery.test.ts)、[projectRecovery](../../../tests/integration/projectRecovery.test.ts) 的适用范围。

新增读取场景检查响应字段、abilities、成员和历史归属，使用两个项目中不同的非零统计识别串项目或漏聚合，并比较项目业务记录前后状态；登录日志的既有写入单独允许。列表、可选成员、详情和概览均有匿名访问边界。它们是已提交的验证代码，实际结果仍以对应候选的远程 CI 为准。

本次文档更新没有运行测试。正式 CI 使用独立合成库，记录来源、目标和被测候选 SHA；[覆盖率配置](../../../tests/coverage-baseline.json)将原项目权限实现的关键门槛等值迁至 domain/project/access.ts，行与分支均要求 100，不能把重导出空壳的覆盖当作实现覆盖。该数字是配置要求，不是本轮测得成绩。登录迁移、真实 OAuth、全量 A 验收、B 写入重构及 C AI 重构均不因此视为已完成。

禁止跳过服务端权限、仅隐藏按钮代替授权、删审计／Outbox 来降低依赖，或把当前主库用于“只读”验证。连接本身含 WAL 与结构自愈；调用 API 读取不等于数据库绝对无写入。业务写入、真实附件和模型副作用另按任务范围验证。
