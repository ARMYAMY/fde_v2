# 架构依赖规则与检查边界

本页对应 Issue #112，约束代码依赖，不修改业务权限或数据库。正式自动测试与构建仍在 GitHub 隔离 CI；规则进入 main 和 dev-architecture 的状态以实际 PR、审批和 CI 为准。

## 检查入口

`node scripts/architecture/check.mjs` 只读取源码、规则及基线，使用现有 TypeScript 解析器和项目路径配置，不导入或执行业务模块，不打开数据库、不启动服务、不调用模型。

`--json` 输出绑定当前输入的详细结果；`--inspect` 只输出审查结果且返回退出码 2，不能当作门禁通过。没有自动改写基线的参数。

检查器单元验证位于 [architecture.test.ts](../../tests/unit/architecture.test.ts)，由现有隔离 Vitest CI 发现。虚构源码夹具只在 FDE_TEST_ROOT 中创建，测试不会导入夹具模块，也没有批量删除夹具的脚本。

[Issue #125](https://github.com/ARMYAMY/fde_v2/issues/125) 为 `project` 模块补入 `db/repositories/project-ai/` 前缀，新仓储不能因离开 api 目录而漏掉业务模块循环检查。db 已在源码根、服务端根与数据边界内，类型配置也已包含 db；本次不新增边界例外、不改变禁止规则，仅同步已审查路径归属及规则摘要绑定，原 96 条例外保持逐项相同。覆盖统计同时增加 `db/repositories/**/*.ts`，不把 schema/迁移工具全部纳入，也不降低数字门槛；实际结果查关联 PR 的当前候选及合入 CI。

## 当前阻断规则

| 规则 | 检查范围 |
| --- | --- |
| domain-boundary | 根 domain 不依赖 api、db、src、Node 内置模块、ORM 或页面资产 |
| browser-server-runtime | src 中运行时导入不得指向 api、db、Node 内置模块和 ORM |
| browser-runtime-closure | 浏览器入口的内部依赖闭包不得间接加载上述服务端能力 |
| interface-data-access | interfaces、现有 routers／routes 及 context 的直接数据依赖逐边检查；存量显式登记 |
| module-runtime-cycle | 在已声明业务模块中检测新增运行时循环边；浏览器和服务端分别建图 |
| pure-contract-cycle | domain 与 contracts 中的文件依赖不能形成循环，包括类型循环 |
| browser-server-type-boundary | 指向服务端类型的引用须有精确边界说明，不将所有类型引用一律放行 |
| unresolved-local-module | 别名或相对模块解析失败时阻断，不能静默跳过 |
| unsupported-source-import | 产品源码导入分析根目录之外、或被按测试／smoke 排除的仓库内可执行源码时阻断，防止借未扫描中转文件绕过闭包检查 |
| computed-module-review | 非字面量 import／require 表达式进入人工复核清单，新项默认阻断 |

静态 import、re-export、ImportType、import-equals、CommonJS require 与字面量 dynamic import 都被解析。路径按 tsconfig.app.json 或 tsconfig.server.json 解析。源码语法错误、越界路径、源码软链接、缺失的已声明浏览器入口和超量输入会拒绝分析。

注意 TypeScript 的 verbatimModuleSyntax：`import { type X }` 或 `export { type X }` 可能保留空运行时导入，因此检查器依据实际配置分类；不能把行内 type 修饰符直接当成完全擦除。显式 import type／export type 才按对应纯类型处理。

产品源码规则不限制测试为了验证真实 HTTP、权限和数据库而导入后端。测试、real 测试及 smoke 文件不计入产品图；测试环境的授权和数据隔离继续由原测试守卫负责。

上述排除只适用于独立测试／smoke 入口，不允许产品反过来导入这些文件作为中转。仓库内未纳入 sourceRoots 的可执行源码也不能被产品静默引入；需要先明确模块归属、纳入检查范围并经评审，不增加通配豁免。

## 共享类型的精确例外

当前明确允许四个来源对 api/router.ts 的纯类型导入：src/providers/trpc.tsx、src/pages/ProjectList.tsx、src/pages/QuoteList.tsx、src/hooks/useQuoteAiTask.ts。它们的运行时导入仍然会失败。

两个 KbReviewFinding 的服务内类型依赖在基线中逐项登记为技术债务，后续迁入时将公开类型移入 contracts。不能据此增加其他服务类型的通配豁免。

## 存量基线

首份基线固定源码提交为 `5b0f2d79d7e28c6605d8a66caab4f557154c21d8`，由仅解析源码的审查生成：472 个产品源码文件，1710 条内部依赖边。首次登记 97 条存量例外：92 条接口直接数据依赖、2 条内部服务类型依赖、3 条服务端业务模块循环边。没有观察到浏览器加载服务端运行时边，也没有观察到非字面量模块表达式；这不是完整安全证明。

项目读取样板 PR #114 消除了一条 `api/routers/project.ts` 到 `api/repositories/projectRepository.ts` 的直接依赖，并在同批变更中精确裁减对应例外，保留 96 条。97 是首次基线数量；当前例外逐项以 scripts/architecture/baseline.json 为准，不以数量相同作为放行条件。

每条基线记录规则、来源、解析后目标、导入类型、理由、模块维护责任、关联 Issue、复查状态与清理条件。首份记录的维护人待团队分配、非作者 PR 评审尚待完成，不伪称已经批准。

比较以规则、来源、目标和导入类型组成的精确键执行，不按问题总数执行。因此替换为另一条同数量违规会失败。已经消失的例外必须在同一评审变更中裁减，避免之后重新引入旧违规仍被放行。规则内容摘要与基线绑定，修改规则必须显式评审相应基线。

基线和规则不是自动批准工具：修改它们要说明差异并经非作者评审，明确的权限绕过或凭据泄露不能以存量记录代替修复或安全验收。检查器不会自动增加或删除例外。

## 覆盖与限制

业务模块映射先覆盖身份、项目、客户、报价和知识五组的明确入口，新模块在迁入时更新地图与规则。未声明模块不冒充已检查跨模块循环。模块循环表示业务模块依赖关系，不等于每个源文件在执行时都会递归。

浏览器图从已声明的 main／prototype 入口解析，服务端图从 boot 和解析子进程入口解析，各自只采用真实可达的内部运行时边；共享 contracts 文件按各自入口的可达性归属，不能仅因路径不在 src 就认作服务端代码。新增产品运行入口应同步声明并复核；入口之外的全部产品文件仍执行单边边界与解析检查。

计算式路径、动态插件、第三方包的条件导出、SQL 权限范围、反射、任意字符串拼接、配置导致的副作用和事务顺序，仍需人工核对及对应测试。检查器不解析 CSS 内部导入，不执行动态表达式，不把静态文件图当作最终浏览器打包产物证明。

domain 规则目前检查导入依赖边界，不是完整语义纯度证明。没有 import 的 ambient process、fetch 或其他全局能力使用仍需人工核对，不能仅凭门禁通过宣称业务规则完全纯净或无副作用。

新增或迁入能力必须同时经过已有类型、功能、HTTP、浏览器、构建和数据检查。架构依赖检查是补充，不替代业务权限、运行隔离或人工评审。
