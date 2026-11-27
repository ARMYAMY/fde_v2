# 身份与账号模块

负责登录、GitHub OAuth 会话、退出、注册审批、强制改密和账号生命周期；项目或报价的具体资源权限归相应业务模块。主要维护人、替补检查人：待团队指定。

## 当前代码与状态

以下是当前实现入口。[Issue #115](https://github.com/ARMYAMY/fde_v2/issues/115) 将密码登录的应用编排、账号状态纯规则与数据访问分开；注册、GitHub OAuth、退出、当前用户查询和改密仍沿用原实现。实际验证结果以该 Issue 关联 PR 的被测提交和 CI 记录为准。

| 职责 | 现有路径 | 边界 |
| --- | --- | --- |
| 页面 | [Login](../../../src/pages/Login.tsx)、[GithubCallback](../../../src/pages/GithubCallback.tsx)、[AccountCenter](../../../src/pages/AccountCenter.tsx) | 展示和交互，不决定服务端授权 |
| 浏览器会话 | [useAuth](../../../src/hooks/useAuth.ts)、[tRPC Provider](../../../src/providers/trpc.tsx) | 用户快照、缓存及 Cookie 请求；本地快照不是服务端身份凭据 |
| API | [auth router](../../../api/routers/auth.ts)、[OAuth HTTP](../../../api/routes/auth.ts)、[userAdmin](../../../api/routers/userAdmin.ts) | 现有 tRPC 和 HTTP 协议保持兼容 |
| 密码登录用例 | [loginWithPassword](../../../api/application/identity/login.ts) | 查询账号、失败限额、验密、状态检查、条件升级旧哈希、记日志、清账号失败计数、签发令牌；路由保留输入校验、错误映射和 Cookie 写入 |
| 账号状态规则 | [loginStatusRejection](../../../domain/identity/login.ts) | 只有 approved 允许密码登录；pending、rejected、disabled 和未知状态沿用原拒绝文案，不含数据库或密码技术实现 |
| 登录数据访问 | [loginRepository](../../../api/repositories/identity/loginRepository.ts) | 查询账号、插入登录日志；旧哈希升级以账号 ID 和原哈希共同限定更新，保留并发改密保护 |
| 身份上下文 | [context](../../../api/context.ts)、[middleware](../../../api/middleware.ts) | 校验令牌、账号 approved、tokenVersion；区分普通／管理员／改密限制 |
| 生命周期 | [accountLifecycle](../../../api/services/accountLifecycle.ts)、[memberProvisioning](../../../api/services/memberProvisioning.ts) | 账号状态、改密、撤销、管理员保护及审计 |
| 技术能力 | [authToken](../../../api/services/authToken.ts)、[authCookie](../../../api/services/authCookie.ts)、[passwords](../../../api/services/passwords.ts)、[passwordAttempts](../../../api/services/passwordAttempts.ts) | 令牌、HttpOnly Cookie、密码校验和失败限额，不能移到浏览器 |

数据涉及 users、loginLogs、userPermissions 等现有结构；连接入口是 [api/queries/connection.ts](../../../api/queries/connection.ts)，表结构见 [db/schema.ts](../../../db/schema.ts)。GitHub OAuth 的结构兼容逻辑也必须列入后续迁移依赖。本文不提供真实账号提权或配置凭据的命令。

## 对外能力与影响

项目等业务通过现有 context／middleware 获取受信任操作者；资源能否访问仍由各业务的规则和 SQL 范围决定。UI 隐藏、localStorage 用户快照和管理员页面不能替代后端检查。

修改账号状态、角色、改密或令牌版本会影响所有模块的在途请求和会话。保持旧令牌撤销、默认密码会话限制、唯一管理员保护和登录／退出的响应 Cookie 行为。真实 GitHub OAuth 和合成账号验证分别记结果。

密码登录保留原行为顺序：先通过密码与账号状态检查，再按需升级旧哈希；成功日志写入后清账号失败计数，再签发令牌，最后由路由设置 Cookie。不存在的账号与密码错误返回相同文案；失败、限额或输入错误不会设置登录 Cookie。`mustChangePassword=true` 或使用默认密码 `1234` 时只签发受限会话，不能访问项目接口，改密后旧会话失效。

旧哈希升级与成功日志不在同一事务中：若升级完成后日志写入失败，请求报错且不设置 Cookie，但哈希可能已更新。这是保留的既有部分成功风险，有明确故障测试，本轮没有静默改成新的事务或重试规则；后续若修复，应单独定义兼容性与恢复验收。

## 验证入口

- [真实 HTTP 身份与权限测试](../../../tests/integration/authHttp.test.ts)：注册审批、会话撤销、强制改密、管理员限制及数据边界。
- 密码登录样板在同一 HTTP 测试文件中覆盖账号状态拒绝、通用凭据错误、旧哈希升级与响应／Cookie、限额、成功后清计数、非法输入及日志失败边界；另覆盖非 `1234` 密码且 `mustChangePassword=true` 的受限会话、项目访问拒绝和改密后恢复。
- [账号生命周期](../../../api/services/accountLifecycle.test.ts)、[令牌](../../../api/services/authToken.test.ts)、[Cookie](../../../api/services/authCookie.test.ts)、[密码限额](../../../api/services/passwordAttempts.test.ts)。
- [用户管理界面](../../../tests/userAdminAddMember.test.tsx)、[路由守卫](../../../tests/adminRoute.test.tsx)。

正式检查在 GitHub 隔离 CI，使用合成账号与独立数据库；测试定义、覆盖率阈值与 CI 通过分别记录，本文不提供通过结论。不拿真实 GitHub 用户或服务器主库作夹具。A 的项目业务只读仍允许既有登录日志／会话写入，必须单独记录。

## 后续目标

密码登录已提供应用层、业务层和数据层样板；其余身份用例按既有公开协议逐步整理，不代表全身份模块已经迁完。令牌、Cookie、密码和失败限额继续复用现有 `api/services` 安全能力；后续是否迁入 `api/core/security` 另按实际用例决定，不复制第二份实现。注册、OAuth、退出、`me` 和 `changePassword` 的修改先沿上表现有入口定位。
