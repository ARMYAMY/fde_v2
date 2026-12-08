# 新旧部署验证范围与 CI 调度

对应 [Issue #240](https://github.com/ARMYAMY/fde_v2/issues/240)。核查日期 2026-12-07；起点 dev-architecture `cd29b3b09e4996c6bcae3f027a140570eb6bd5fc`。

## 部署是否仍在使用

负责人本次明确确认：旧环境仍在使用或需要保留回退能力。因此保留旧部署资产和演练，不把新 integration 准备当成已完成旧环境替换。

仓库的[运维手册](../../scripts/local-ops/README.md)及[历史发布快照](DEPLOYMENT_BASELINE.md)记录的是 2026-11-26 的 Apache → FDE 主服务；[旧 Caddy 手册](../../deploy/https/README.md)是另一套 IP HTTPS/双服务方案。文档存在不能证明两套目前实际在哪台机器运行。本轮没有连接服务器，未核实实时 PID、监听、配置或运行版本；不会宣称旧 Caddy 已停用或新 Nginx 已上线。integration 的[运行包](../deployment/integration-release.md)、[systemd](../deployment/integration-systemd.md)、[入口与切换](../deployment/integration-entry-release.md)仍各自有独立环境验收边界。

## 哪些覆盖相似，哪些不可替代

| 行为 | 旧 Caddy 路径 | 新 integration 路径 | 处理 |
| --- | --- | --- | --- |
| 实际应用、登录、改密、持久化 | 旧发布结构和 Caddy/回环后端 | 实际归档包、干净 Ubuntu、Nginx、独立恢复目录 | 行为相似，但对象、入口和运行环境不同；保留两套适用验收 |
| 开机自启和真实整机重启 | QEMU Ubuntu 22.04 客体三次开机；启用的双服务与回退状态跨 boot 验证 | GitHub Ubuntu 24.04 VM 上真实 systemd 启停；不重启整台 Runner | 新服务重启不能冒称整机冷启动；保留旧 VM |
| 网关/后端独立故障恢复 | Caddy 与后端各自恢复、对端 PID 不变；内部健康计时器恢复卡住后端 | 新应用与 Nginx 的各自模板和切换机制 | 拓扑不同；不删除旧服务与计时器断言 |
| 证书与维护状态 | 内部 CA 摘要、维护模式在网关故障及回退重启后保持 | 合成受信 CA/SAN、TLS、Secure Cookie、代理头覆盖及访问限制 | 不用合成 Nginx 证书代替 Caddy 持久化验证 |
| 端口隔离和邻近应用 | 外部监听占用不被抢占、酒店端口持续可用 | CI 网络命名空间内 Nginx 443、外部不能直连应用回环端口 | 两套各有目标，不通过删旧断言去重 |
| 旧应用回退及其后台写入 | 固定 `8621c85…` 回环恢复入口、维护页、改密保留、跨 boot 提醒写入 | 两份同源码物理包切换与回退 | 新测试不是跨版本回退，保留旧演练；也不冒称它验证任意现网旧包 |
| 数据盘和只读发布目录 | 不是本路径的覆盖目标 | 正确挂载、缺盘、错误文件系统、重新挂载、真实归档包只读及 OCR | 新包/挂载检查保留 |
| current 切换与记录 I/O 故障 | 旧环境的专属回退流程 | 旧值冲突、并发锁、错误包、原子切换、启动失败、write/fsync 故障及恢复失败 | 新专项保留，不能用旧 VM 替代 |

旧驱动：[https-systemd-vm.sh](../../scripts/ci/https-systemd-vm.sh)、[systemd-guest.py](../../tests/systemd-guest.py)、[https_cutover.py](../../tests/https_cutover.py)。新驱动：[systemd-vm/run.sh](../../scripts/ci/integration-release/systemd-vm/run.sh)、[entry.sh](../../scripts/ci/integration-release/systemd-vm/entry.sh)。本次不修改或删除这些测试主体。

## 精简发生在哪里

1. 新 Nginx 资产 `deploy/integration-nginx/**` 明确选择完整业务、运行包、新 VM；不因路径未登记而附带旧 Caddy VM。
2. 五份已核对文档采用明确映射，仍属于操作/业务验证，绝非普通文档轻量绿灯：

| 文档 | 必须执行 | 不再由该文档单独触发 |
| --- | --- | --- |
| database-bootstrap.md | 完整业务、实际运行包及初始化/恢复 | 两套 VM |
| integration-release.md | 完整业务、实际运行包及业务/附件恢复 | 两套 VM |
| workspace-worker-stop.md | 完整业务（含真实队列停止/在途测试）、实际运行包 | 两套 VM；应用 SIGTERM 联合验收仍属 #238 |
| integration-systemd.md | 完整业务、运行包、新 systemd/挂载 VM | 旧 Caddy VM |
| integration-entry-release.md | 完整业务、运行包、新 Nginx/换包/恢复 VM | 旧 Caddy VM |

映射检查旧、新两侧正文。表格是各文档当前内容的基础范围；任一侧加入或移除新服务、Nginx 或挂载操作引用，至少增加新 VM，不能把已知文档路径当作固定豁免。任一侧包含旧服务、旧端口、固定旧恢复版本、旧运维、旧后端/网关配置标识（如 FDE_BOOT_ENTRY、FDE_BIND_HOST、FDE_GATEWAY_MODE、FDE_TLS_CONFIG 及 tls-provided.caddy）或公共 CI 的明确操作引用（包括 URL 编码路径）时，回到全部检查。未列出的敏感文档和未知路径继续全量；命令块不会变成轻量文档。混合 PR 按全部路径取并集，重命名前后两端都参与，已有启动/环境/依赖/公共 CI 的全量规则保持。认证、权限、共享契约的完整业务回归和数据库路径的运行包检查不减少。

3. 保留的旧 VM 使用自身 Runner、源码归档、固定恢复源码和合成数据，无需消费 business 或 package Job 产物；因此与业务和新包并行。失败路径可能多运行已启动的独立检查，但最终门禁必须等全部必需结果并拒绝失败、取消、缺失或意外跳过。
4. 原先附在旧 VM 后面的正式包生成分离为 production-release，只允许 main 的手动完整运行，在 scope 有效且业务、新包、旧 VM 全成功后构建。候选核验、固定恢复源码和原离线构建约束保留。最终 foundation 还必须等待并检查该构建结果；其他事件必须明确跳过正式包，不能把手动 business-only/rollback-only 当完整放行。

## 安全回退与验证证据

完整 PR diff、实际合并候选父提交、移动基线、删除/重命名、未知文件、非法差异或不可读内容的规则保留。范围计算失败选择全部检查且 valid=false，最终仍失败。旧后端入口的单独标识、赋值、变量展开及 URL 编码在五份文档的新旧两侧均有回归；配置名按 ASCII 标识符判断边界，中文正文紧邻时仍识别；带 ASCII 前后缀的较长名称（如 FDE_BOOT_ENTRY_EXTRA）不误认作原配置。两类均覆盖五文档新增/删除，保留纯新部署精简对照。另从实际旧 systemd 服务、Caddy/TLS 与检查器提取专属配置标识，逐项要求旧 VM 不可漏选，并保留纯新 Nginx/新服务的精简对照。映射和调度的回归用例随 scope Job 在 GitHub 一次性环境执行；本机仅静态检查，不运行应用测试或构建。

本次需要完整业务、运行包、新 VM 和旧 VM 的固定候选验证；实际 SHA、CI、测试数量和耗时在 Issue/PR 记录。没有通过的检查不得写已通过；普通 PR 不超过十分钟仍以实测为准，不把历史时间回放当实测收益。

恢复方式为反向 PR，恢复此前范围与串行调度；本次无业务/数据库变更，不部署或迁移真实数据，不清理服务器、主工作树、备份或旧部署文件。
