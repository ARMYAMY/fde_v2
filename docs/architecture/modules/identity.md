# 身份与账号模块

负责登录、GitHub OAuth 会话、退出、注册审批、强制改密和账号生命周期；项目或报价的具体资源权限归相应业务模块。主要维护人、替补检查人：待团队指定。

## 当前代码与状态

以下为固定 `5b0f2d79d7e28c6605d8a66caab4f557154c21d8` 的现有入口。本次工程文档没有重写登录或改动账号权限；后续迁移在对应 PR 更新状态。

| 职责 | 现有路径 | 边界 |
| --- | --- | --- |
| 页面 | [Login](../../../src/pages/Login.tsx)、[GithubCallback](../../../src/pages/GithubCallback.tsx)、[AccountCenter](../../../src/pages/AccountCenter.tsx) | 展示和交互，不决定服务端授权 |
| 浏览器会话 | [useAuth](../../../src/hooks/useAuth.ts)、[tRPC Provider](../../../src/providers/trpc.tsx) | 用户快照、缓存及 Cookie 请求；本地快照不是服务端身份凭据 |
| API | [auth router](../../../api/routers/auth.ts)、[OAuth HTTP](../../../api/routes/auth.ts)、[userAdmin](../../../api/routers/userAdmin.ts) | 现有 tRPC 和 HTTP 协议保持兼容 |
| 身份上下文 | [context](../../../api/context.ts)、[middleware](../../../api/middleware.ts) | 校验令牌、账号 approved、tokenVersion；区分普通／管理员／改密限制 |
| 生命周期 | [accountLifecycle](../../../api/services/accountLifecycle.ts)、[memberProvisioning](../../../api/services/memberProvisioning.ts) | 账号状态、改密、撤销、管理员保护及审计 |
| 技术能力 | [authToken](../../../api/services/authToken.ts)、[authCookie](../../../api/services/authCookie.ts)、[passwords](../../../api/services/passwords.ts)、[passwordAttempts](../../../api/services/passwordAttempts.ts) | 令牌、HttpOnly Cookie、密码校验和失败限额，不能移到浏览器 |

数据涉及 users、loginLogs、userPermissions 等现有结构；连接入口是 [api/queries/connection.ts](../../../api/queries/connection.ts)，表结构见 [db/schema.ts](../../../db/schema.ts)。GitHub OAuth 的结构兼容逻辑也必须列入后续迁移依赖。本文不提供真实账号提权或配置凭据的命令。

## 对外能力与影响

项目等业务通过现有 context／middleware 获取受信任操作者；资源能否访问仍由各业务的规则和 SQL 范围决定。UI 隐藏、localStorage 用户快照和管理员页面不能替代后端检查。

修改账号状态、角色、改密或令牌版本会影响所有模块的在途请求和会话。保持旧令牌撤销、默认密码会话限制、唯一管理员保护和登录／退出的响应 Cookie 行为。真实 GitHub OAuth 和合成账号验证分别记结果。

## 验证入口

- [真实 HTTP 身份与权限测试](../../../tests/integration/authHttp.test.ts)：注册审批、会话撤销、强制改密、管理员限制及数据边界。
- [账号生命周期](../../../api/services/accountLifecycle.test.ts)、[令牌](../../../api/services/authToken.test.ts)、[Cookie](../../../api/services/authCookie.test.ts)、[密码限额](../../../api/services/passwordAttempts.test.ts)。
- [用户管理界面](../../../tests/userAdminAddMember.test.tsx)、[路由守卫](../../../tests/adminRoute.test.tsx)。

上述只是现有测试入口，本轮文档任务未运行。正式检查在 GitHub 隔离 CI，使用合成账号与独立数据库；不拿真实 GitHub 用户或服务器主库作夹具。A 的项目业务只读仍允许既有登录日志／会话写入，必须单独记录。

## 后续目标

接口和页面按既有公开协议逐步整理，身份应用用例归 api/application/identity，服务端令牌／密码能力归 api/core/security，纯账号规则才进入 domain/identity。目录属于后续目标，当前不能按这些路径直接找已迁移实现；先沿上表的实际入口开发。
