# Workspace Worker 停止领取与在途等待

对应 [Issue #230](https://github.com/ARMYAMY/fde_v2/issues/230)，属于部署准备 C4 的独立切片。它只增加一个 Worker 实例的停止能力，不代表完整应用的安全停机、所有 Worker 整改或服务器部署已经完成。生产启动接线及与 C3 的联合演练留在后续批次。

## 先从哪里读

Worker 是执行后台工作的循环；Job 是后台任务，Outbox 是等待处理的业务事件。一次 Workspace 轮询先回收过期租约，再处理 Outbox，最后处理 Job。执行令牌用于阻止旧执行者覆盖新执行者的结果。

| 位置 | 当前职责与停止能力 |
| --- | --- |
| [workspaceWorker.ts](../../api/services/workspaceWorker.ts) | 每个实例独立轮询，默认批次上限 Outbox 20、Job 5；本单处理其停止边界 |
| [backgroundJobs.ts](../../api/services/backgroundJobs.ts)、[domainOutbox.ts](../../api/services/domainOutbox.ts) | 唯一领取、完成/失败、执行令牌及过期租约恢复；本单只调用，不改事务或表结构 |
| [boot.ts](../../api/boot.ts) | 启动 HTTP、Workspace 和其他后台工作，尚未统一保存所有停止句柄或绑定整个应用的信号收尾；本单不改 |
| [openjiuwenMemoryWorker.ts](../../api/workers/openjiuwenMemoryWorker.ts) | 记忆投递循环及启动延时；启动返回定时器，未提供当前执行的排空承诺 |
| [openjiuwenKbWorker.ts](../../api/workers/openjiuwenKbWorker.ts) | 知识库同步；返回的停止函数清除定时器，未等待当前同步 |
| [analysisWorker.ts](../../api/services/analysisWorker.ts) | 拜访任务串行执行及重启恢复；未提供统一的停止/排空入口，相关业务由成员任务维护 |
| [quoteEstimateJobs.ts](../../api/services/quoteEstimateJobs.ts) | 报价任务领取、心跳及延时/定时调度；未提供进程级统一停止句柄 |
| [documentParserProcess.ts](../../api/services/documentParserProcess.ts) | 单次解析支持超时、Abort 和关闭后释放容量；进程退出时与所有解析子进程的统一协调仍待验收 |

上表是本轮源码只读盘点，不把“没有统一停止接口”一概定性为线上 Bug。其他模块、业务权限、外部结果幂等性需要分别检查。

## 本实例如何停止

持有启动函数返回的停止函数；请求停止时立即关闭本实例后续轮询，并阻止下一次领取发起。停止前已发起的领取或已领取的项目属于在途，允许当前处理继续完成或记录失败，不提前清除租约或令牌。

停止函数返回可等待的完成信号。等待结束后，本轮轮询及其异步记账已经结束；它不表示每个业务任务都成功。普通 handler 失败沿用队列的失败/重试规则。如果轮询或记账出现基础设施异常，等待方收到固定错误 `WORKSPACE_WORKER_DRAIN_FAILED`，不能把它当成成功排空。后台 Promise 已有错误接收，不会因为兼容旧调用忽略返回值而产生未处理拒绝；日志不追加原始 SQL、任务内容或凭据。

重复停止返回同一个完成信号。旧调用可以继续忽略返回值，但部署收尾方必须等待并处理拒绝。停止只影响这个实例，其他实例仍按原有领取与令牌规则执行。重建新实例后，未领取工作可以继续处理，已完成结果不因停止而重跑。

租约回收中的 Job、Outbox 两条链已经启动后，必须等两条都结束，再传播失败；一条失败不能提前报告停止，也不能让下一轮与另一条尚未结束的写入重叠。专用回归分别暂停 Job 或 Outbox 的真实回收写入，并让另一条失败；释放暂停点前停止信号保持未结束，释放后完成两条过期记录的真实写回，再返回固定错误。停止信号结束后核对没有该实例的后续数据库调用。

本函数不强行取消 handler，也没有内部等待期限；handler 自己不能等待自己的排空信号。后续进程编排层必须设置有限等待预算，超时后明确记录未完成项并按原租约/重启规则恢复，不能无限等待或提前把尚在执行的任务标回 pending。

## 先验证什么，再接入应用

新增 [workspaceWorkerStop.test.ts](../../tests/integration/workspaceWorkerStop.test.ts) 只替换数据库连接，使用真实队列、令牌和 Worker；暂停点由本用例的 Promise 门控制，不请求真实模型。覆盖当前 Job 成功/失败、Outbox 后续项和 Job 阶段不领取、立即停止、另一个实例继续工作、基础设施错误明确拒绝。完成后检查状态、attempts、令牌及执行次数，失败时也先释放自己的 handler 再回滚夹具。

原有 [workerLifecycle.test.ts](../../tests/integration/workerLifecycle.test.ts) 和 [concurrencyRecovery.test.ts](../../tests/integration/concurrencyRecovery.test.ts) 保留，继续覆盖租约、重试及独立进程中断，不重复复制。本批正式测试和构建仅在 GitHub 隔离 CI；实际失败/通过与固定 SHA、源码树记录在关联 Issue/PR，不能用本文代替运行证据。

本批验收后，再协调应用层保存停止句柄、停止接收新写入、按限时等待所有 Worker/解析子进程、关闭 HTTP，以及真实 SIGTERM/超时/强制结束后的恢复。C3 未合入前，不同时改其部署/VM 文件；其他在途业务文件也按各自负责人协调。

大白话：先让这个后台执行器知道“别领新活，把手上的活收完，并告诉调用方结果”。这是部署准备的基础能力，还没有给整个应用接上退出流程，也没有操作服务器。
