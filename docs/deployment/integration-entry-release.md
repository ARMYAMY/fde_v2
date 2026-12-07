# 联调 HTTPS 入口与发布切换（C 第三批）

对应 [Issue #228](https://github.com/ARMYAMY/fde_v2/issues/228)，承接[运行包](integration-release.md)和[服务／数据盘保护](integration-systemd.md)。本单只开发模板和临时 VM 演练，不连接、初始化或发布真实服务器，也不晋级 main。

## 访问入口

先确认集团有没有统一入口、谁管理域名、证书和续期。如果集团入口可复用，优先复用；本目录 Nginx 是“没有可用集团入口”时的同机备用方案，不要求同时建设两套代理。跨机网关不能直接访问回环端口，若采用跨机入口，须在 D 阶段单独审查监听地址、网段放行、代理身份和限流来源，不能直接开放 18080。

备用拓扑为“受控客户端 → 指定地址 HTTPS 443 → 同机 Nginx → 127.0.0.1:18080 → FDE”。应用使用 `fde` 账号；代理使用 `fde-proxy`，只有绑定低端口所需能力，不能写数据库、附件、发布目录。Nginx 只读 `/etc/fde/nginx.conf` 和 `/etc/fde/tls/`，临时文件写 `/run/fde-proxy/`；不接管既有 Nginx 或 443。

先用 [render.py](../../deploy/integration-nginx/render.py) 生成专用配置。它只接受明确 IPv4 地址和单个主机名，拒绝拼接指令，不安装服务：

```bash
# 仅为文档示例地址，输出文件必须事先不存在。
python3 deploy/integration-nginx/render.py \
  --address 192.0.2.10 --hostname fde.example.invalid \
  --output /tmp/fde-reviewed-nginx.conf
```

部署前由 D 阶段检查人确认端口未占用、DNS、可信证书、私钥权限和续期责任，才把配置和[独立服务模板](../../deploy/integration-nginx/fde-integration-proxy.service)安装到指定位置。代理运行账号须能读证书和私钥（如 root:fde-proxy 0640），不能给所有账号读。配置检查通过后才能启动该独立服务。HTTP 80 不监听、不自动做重定向，入口链接须直接使用 HTTPS。

请求 Host 必须匹配登记主机名，其他 Host 返回 421。代理覆盖而不追加 X-Forwarded-Host、Proto、For、Real-IP，清除 Forwarded 和 Connection，避免客户端伪造信任头。只取真实对端地址；如果前面还有集团代理，不能把所有客户端压成一个来源后冒称限流已正确，须重新核对完整信任链。全局请求上限 50 MiB 与现有后端一致，项目附件仍由后端限制为 10 MiB；连接／发送／读取超时分别为 5／60／120 秒，慢 AI 接口若需要更久须按实际用例评审调整，不能无限等待。代理访问日志仅含 IP、方法、不含查询参数的路径、状态、字节和耗时，不记录请求体、Cookie 或 Authorization；通过 syslog 送本机日志系统。错误日志限 critical；真实日志权限、保留期和容量在 D 核对。

## 配置和目录权限

沿用 `/data/fde/` 的 source、worktrees、dev-environments、releases、environments 和 `.deployment`，本单不改仓库六层源码布局。只有发布管理身份能写 `releases/`、`environments/integration/current` 及其父目录；应用只能写 `data/db`、`data/project-files`、`data/tmp` 和 `logs`。

`/data/fde/environments/integration/.env` 由管理员持有，建议 root:fde 0640，父目录由 root 持有且不可被应用写入。systemd 在运行 Node 前加载它，供 Node 的启动级代理／NO_PROXY 配置生效。采用双方都能识别的简单 `KEY=value`，不用 shell 命令、export 或多行表达式。代理绕过名单由环境登记，至少包含回环地址，按需登记获准内网目标，不在源码硬编码真实集团网段。已知外部 AI、外部写入和 Worker 开关默认保持关闭，只用合成数据；启用属于后续验收和授权。

服务定义的 EnvironmentFile 前置 `-` 是为了缺盘时仍能进入挂载检查；不是允许无配置运行。启动包装器仍要求文件存在，要求正确挂载及数据库兼容，并固定解析 current 一次。当前发布包和真实配置不得来自开发工作树的可写挂载。

## 发布和代码回退

本工具只处理已有服务的换包；首次建目录、建立 current、空库初始化及安装服务是 D 阶段单独批准的操作。安装时将 [release.sh](../../deploy/integration-systemd/release.sh) 放到 `/usr/local/libexec/fde-integration-release`，将同目录 [release.py](../../deploy/integration-systemd/release.py) 放到 `/usr/local/libexec/fde-integration-release.py`，均由 root 持有，应用不能修改。工具不提供可选环境或服务名，不能操作 main 或其他应用。

1. 先锁定经过评审的完整 SHA、CI 合并候选、源码树、运行包归档 SHA-256 和 manifest 摘要。解压到新的 `/data/fde/releases/<完整 SHA>/<运行编号>-<尝试次数>/`，保留所有普通文件模式和内部链接，以 root 持有且禁止组／其他账号写。不要修改现有包或用开发源码直接覆盖。
2. 核对目标环境、配置、当前物理发布路径及恢复材料。真实资料接入前须有独立备份和成功恢复证据；本工具不生成备份，不能把发布记录当恢复材料。存在结构变更时，另外确认旧版本读取当前数据库的能力和新写入保全方式。本工具只用新库工具 verify，绝不自动迁移、初始化或恢复数据库。
3. 明确传入新旧两个完整物理路径。以下是路径格式说明，不是本单授权的真实服务器命令：

```bash
sudo /usr/local/libexec/fde-integration-release switch "$new_release" "$expected_current"
# 明确回旧包也走同一组校验，不恢复数据库：
sudo /usr/local/libexec/fde-integration-release rollback "$old_release" "$expected_current"
```

4. 工具在 `/run/fde-release/integration.lock` 获取非等待锁。旧 current 不匹配、路径／所有权／manifest／文件摘要错误、库与包不兼容时，在停服前拒绝。清单校验以应用账号运行，候选代码不会被 root 执行。包由发布管理者核对审批来源；摘要验证不等同数字签名或来源授权。
5. 先记录状态，再停止且核对 `fde-integration.service` 的进程组为空。用同目录临时链接加原子替换切 current，不先删除旧链接。然后启动，核对真实进程的物理 Node／应用路径及主页就绪。
6. 候选启动失败，尝试停止候选并原子换回旧路径，重新启动旧包。旧服务恢复也以非零退出并记录 `candidate-failed-old-restored`，不能把失败发布报成成功。恢复也失败则为 `recovery-failed-manual-intervention`，停止继续发布，保留现场。
   停服前的 prepared／stopping 记录无法持久化时，直接拒绝，不停止旧服务；停服后记录 write／fsync 失败不能跳过恢复动作。恢复期间记录仍不可写时，继续尝试恢复，保留非零结果并额外输出固定码 `FDE_RELEASE_RECORD_FAILED record-io-failed`。控制台恢复结果独立于最终记录是否落盘；这不保证数据盘整体故障时旧服务一定能启动。
7. 发布者必须在 HTTPS 入口重新登录，检查受影响主要业务与附件，再把记录和结果写回关联任务。控制器的主页检查仅是进程就绪，不替代业务验收。发布记录保存在 `.deployment/records/integration/`，包含新旧提交、源码树、manifest／配置摘要、调用账号、PID 和状态，不记录配置内容或凭据。逐层核对记录目录，不能先穿过符号链接创建子目录后再检查。

SIGTERM／SIGINT 会尝试恢复；SIGKILL、断电和整机异常可能留下中间状态、旧或新指针以及 `.current-*` 临时链接。重新操作前先读记录，核对真实 current／进程／库兼容性，不盲目重试、不自动批量清理。没有自动数据库回退。当前只能声明保留相同数据库的代码换包机制；Worker 的在途任务排空与外部副作用恢复属于 C 第四批，未完成前不向真实业务宣称安全热更新。

## CI 实际验证范围

在同一个被选择的运行包作业中复用前两批结果，接着执行[entry.sh](../../scripts/ci/integration-release/systemd-vm/entry.sh)。Nginx 软件包只从 Ubuntu 源解压到临时目录，记录二进制版本和摘要，不安装或启动宿主默认 Nginx。CI-only drop-in 把代理和应用放在一个无外网路由的测试网络；客户端在另一网络，经具有受信 CA 和正确 SAN 的合成证书访问真正 443。没有访问真实服务器。

- 先在同一上游端口用一次性合成 echo 检查头覆盖，再完整退出 echo、启动真实运行包。该 echo 只证明代理传输契约，不冒充应用业务。
- 先有限等待只读 HTTPS 页面和静态资源就绪，再执行真实 HTTPS 登录、Secure／HttpOnly／SameSite Cookie 会话、项目读取、匿名附件拒绝、上传下载字节摘要，以及外部无法直连 18080。登录和写请求不因等待启动而自动重试。
- 旧值冲突、无效清单、可写发布路径、内容篡改和并发锁均在停服前拒绝；核对原 PID 和 current 保持不变。
- 两份相同源码的物理包切换、显式代码回退、候选启动失败后恢复旧服务、恢复本身失败时非零结果。每次可用状态重新登录读同项目和附件，配置摘要保持不变。
- 在评审对应的固定旧控制器上复现记录写入失败导致旧服务停着，再对新控制器注入停服前写失败、停服后持续 write／fsync 失败、候选启动失败叠加记录失败、恢复结果最终 fsync 失败及恢复也失败的组合。只在 CI 驱动进程中替换记录 I/O 边界，不加入生产故障开关；服务、current、候选校验和恢复启动均为真实执行。核对实际 PID、指针、脱敏诊断及非零结果，恢复后重新通过 HTTPS 登录并读附件。

成功报告 `entry-release-report.json` 与运行包／业务／systemd 报告须有相同完整 SHA 和源码树，并携带本轮归档摘要。两份同源码复制不是跨版本结构兼容测试，也不是集团真实证书、入口、整机重启、Worker 恢复或真实客户资料验收。未取得对应运行成功证据前不记为通过。

大白话：这一批属于服务器部署工程，让用户能从 HTTPS 入口打开知行汇，并让换包出错时有办法恢复旧服务。它不搬业务代码、不动真实服务器；CI 和你的评审 Agent 通过后，才讨论下一步落地。
