# 身份与账号模块

负责登录、GitHub OAuth 会话、退出、注册审批、强制改密和账号生命周期；项目或报价的具体资源权限归相应业务模块。主要维护人、替补检查人：待团队指定。

## 当前代码与状态

以下是本提交的实现入口。[Issue #115](https://github.com/ARMYAMY/fde_v2/issues/115) 将密码登录的应用编排、账号状态纯规则与数据访问分开；[Issue #135](https://github.com/ARMYAMY/fde_v2/issues/135) 继续将页面、密码登录procedure、SQL及安全技术实现归位。注册、GitHub OAuth、退出、当前用户查询和改密仍沿用原行为。本次源码存在不代表已合入集成或完成运行验收，实际版本、CI与用户指定PR Agent评审记录见该Issue的关联PR。

| 职责 | 现有路径 | 边界 |
| --- | --- | --- |
| 页面 | [LoginPage](../../../src/features/auth/LoginPage.tsx)、[旧Login入口](../../../src/pages/Login.tsx)、[GithubCallback](../../../src/pages/GithubCallback.tsx)、[AccountCenter](../../../src/pages/AccountCenter.tsx) | 原页面内容保真迁入features；原路径兼容导出，URL、注册/OAuth展示及视觉保持 |
| 浏览器会话 | [useAuth](../../../src/hooks/useAuth.ts)、[tRPC Provider](../../../src/providers/trpc.tsx) | 用户快照、缓存及 Cookie 请求；本地快照不是服务端身份凭据 |
| API | [密码登录procedure](../../../api/interfaces/identity/passwordLogin.ts)、[auth router](../../../api/routers/auth.ts)、[OAuth HTTP](../../../api/routes/auth.ts)、[userAdmin](../../../api/routers/userAdmin.ts) | 原auth.login注册委托新procedure；输入、错误及Cookie时机保持，其他procedure主体不改 |
| 密码登录用例 | [loginWithPassword](../../../api/application/identity/login.ts) | 查询账号、失败限额、验密、状态检查、条件升级旧哈希、记日志、清账号失败计数、签发令牌；路由保留输入校验、错误映射和 Cookie 写入 |
| 账号状态规则 | [loginStatusRejection](../../../domain/identity/login.ts) | 只有 approved 允许密码登录；pending、rejected、disabled 和未知状态沿用原拒绝文案，不含数据库或密码技术实现 |
| 登录数据访问 | [db loginRepository](../../../db/repositories/identity/loginRepository.ts)、[旧路径兼容](../../../api/repositories/identity/loginRepository.ts) | SQL原样迁入db，仍用同一连接；旧哈希升级以账号 ID 和原哈希共同限定更新，保留并发改密保护 |
| 身份上下文 | [context](../../../api/context.ts)、[middleware](../../../api/middleware.ts) | 校验令牌、账号 approved、tokenVersion；区分普通／管理员／改密限制 |
| 生命周期 | [accountLifecycle](../../../api/services/accountLifecycle.ts)、[memberProvisioning](../../../api/services/memberProvisioning.ts) | 账号状态、改密、撤销、管理员保护及审计 |
| 技术能力 | [core authToken](../../../api/core/security/authToken.ts)、[core passwords](../../../api/core/security/passwords.ts)、[authCookie](../../../api/services/authCookie.ts)、[passwordAttempts](../../../api/services/passwordAttempts.ts) | JWT与密码算法只有一份core实现，旧services重导出；Cookie、共享内存限额保持原处，不能移到浏览器 |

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

本提交的密码登录链路为features/auth页面→interfaces/identity密码procedure→application/identity用例→domain状态规则、db身份仓储和core/security能力。旧页面、仓储和安全服务路径只兼容导出，原限额计数器和Cookie不复制；core令牌读取原统一env、db仍引用api/queries/connection，分别登记为配置/连接过渡，不借此搬迁基础设施。

关键覆盖最低值从旧authToken/passwords实现路径等值转移到core：令牌行/分支90/90，密码90/85；数字不降低，不用旧空壳覆盖替代实现。原HTTP、令牌、密码、Cookie、限额及成员回归保持，本次是否通过看固定候选的隔离CI报告。不为迁移重复编写已有行为测试。

#131/#133的项目schema、路由、仓储、概览、共享测试及#132/PR#134的成员页面测试均不修改；package.json由Lxyand1负责#131必要登记，本批只读。完成自检和CI后交用户指定PR Agent，通过前保持未合并。其余账号用例、真实OAuth和部署不因此算完成。

## 登录来源与找回密码（#146、#149、#153）

| 身份来源 | 账号对应方式 | 本地登录与找回 |
| --- | --- | --- |
| 本地注册 | users.id 为工作台身份，用户名唯一，注册后待审批 | 启用后可由管理员核验本人、重置工作台密码 |
| GitHub | 绑定 github_id，用户名相同不合并账号。是否配置 OAuth 以当前环境为准 | 仅 OAuth 的账号由本人在 GitHub 找回。另有有效本地凭据时可单独重置工作台密码 |
| Keycloak 用户名映射 | 管理员按用户名登记工作台账号，未接入 SSO | 无本地凭据时由管理员开通，已开通时走本地重置。不会同步外部密码或账号状态 |
| 未识别来源 | 不自动绑定 | 联系运维核验，不开放管理员重置 |

登录页的[找回入口](../../../src/features/auth/PasswordHelp.tsx)只在设备上生成申请说明。用户自行私发，由管理员独立核实身份并单独交付临时密码。系统不自动发信，不提供匿名账号查询或直接改密。其他管理员不能代改管理员密码，管理员忘记密码须由授权运维按团队恢复流程处理。

本人接口仅返回自己的办理方式。管理员列表显示用户名、显示名、实名、来源、角色、状态、GitHub ID、最近登录与办理方式，不返回凭据。管理员重置在事务内重查管理员资格、目标状态与凭据版本，停用或未批准时拒绝。重置后旧会话及 PAT 失效，临时密码只能用于强制修改，改密后重新登录。只在本地改密完成后才允许关联的 GitHub 登录。既有独立业务授权保持不变。

[身份规则](../../../domain/identity/passwordRecovery.ts) · [管理与撤销测试](../../../api/routers/userAdmin.test.ts) · [回调测试](../../../api/routes/authGithub.test.ts) · [登录页测试](../../../tests/e2e/account-recovery.spec.ts)。上线前以合成账号核验，外部服务的真实配置需由相应环境负责人确认。

## 个人设置（#414）

[个人中心](../../../src/pages/AccountCenter.tsx)与[系统设置](../../../src/pages/SystemSettings.tsx)共用个人资料与真实改密表单。强制改密时不加载个人资料和 Agent 接入。按融合原型，[头像](../../../src/features/auth/ProfileAvatar.tsx)裁为方形后只保存在当前站点、当前浏览器的账号 ID 下，换浏览器不会同步，公用设备请恢复默认并保存后再退出。角色与账号状态仍由服务端管理。验证见[个人设置回归](../../../tests/e2e/personal-profile.spec.ts)。

## 成员角色与公共服务（#148、#151、#154）

管理员在用户管理中显式为已启用成员分配维护者身份。存储复用 users.role 文本列，现有 admin、user 和独立报价合同授权均不回填。未识别角色按普通成员处理。部署前核对旧库是否已有 maintainer 字面值，有则先核实来源和成员资格。禁止按姓名批量赋权。角色变更递增凭据版本并保留审计，同值重提不重复更新，管理员不能降级自己。

[共享角色定义](../../../contracts/accountRole.ts)与[设置页面](../../../src/pages/SystemSettings.tsx)按账号提供入口。普通成员保留个人设置。维护者可在公共服务读取、检测和调整现有模型、优先级与备用连接，不能新增或删除连接、改地址或密钥、操作全局停用开关。管理员保留原有 AI 中台、账号、人员、工具与审计管理。公共模型不授予项目或客户权限。后端在[配置接口](../../../api/routers/aiSettings.ts)和[模型服务](../../../api/services/aiServiceConfig.ts)分别验证角色、连接及保存时身份。角色撤销时先改回普通成员，代码回退不改变独立业务授权。

[双账号回归](../../../tests/e2e/maintainer-settings.spec.ts) · [合成模型服务与接口测试](../../../tests/integration/aiServiceHttp.test.ts)。未接入原型中尚无正式业务接口的移交、回收和全局操作记录页。
