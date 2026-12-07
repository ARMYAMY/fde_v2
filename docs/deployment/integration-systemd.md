# 联调服务启动、重启与数据盘演练

本页对应 [Issue #199](https://github.com/ARMYAMY/fde_v2/issues/199)。运行环境是 GitHub 分配给该作业的一次性 Ubuntu 24.04 x86_64 虚拟机。应用由虚拟机内的 systemd（Linux 服务管理器）启动，使用非 root 的 `fde` 账号。C 第三批的生产模板采用同机回环地址，临时 VM 另加专用网络命名空间，供应用与 Nginx 共用，测试客户端在第二个空间且没有外网路由；测试 drop-in 不交付真实服务器。所有账号、项目和磁盘均为本轮合成数据。

## 服务从哪里启动

| 位置 | 用途 |
| --- | --- |
| `/etc/fde/integration-data.uuid` | 管理员登记的 ext4 文件系统 UUID，保存在系统盘。服务启动时用它核对实际挂载在 `/data` 的设备 |
| `/data/fde/releases/<完整提交>/<运行编号>-<尝试次数>/` | 发布包物理目录，应用账号只读 |
| `/data/fde/environments/integration/current` | 指向本轮包。启动时解析为固定物理路径 |
| `/data/fde/environments/integration/.env` | 受限配置，权限由管理员设置 |
| `/data/fde/environments/integration/data/` | `db/fde_training.db` 保存数据库，`project-files/` 保存附件，`tmp/` 保存临时文件 |
| `/data/fde/environments/integration/logs/` | 预留的应用日志目录。systemd 的启动和拒启原因另记入 journal |

服务定义和启动检查在 [部署模板](../../deploy/integration-systemd/) 中。只有挂载和发布路径都符合登记值，服务才使用运行包内的新库工具验证数据库并启动应用。初始化是单独的准备步骤。

## 在 PR 上验收

打开 PR 的 **Isolated integration runtime package** 检查。工作流先从当前合并候选构建、校验并解压运行包，然后在同一台临时虚拟机内使用独立测试盘依次执行以下步骤。

1. 挂载正确盘，初始化合成库并启动服务。通过正式 HTTP 接口登录并修改初始密码，创建项目，记录项目标识。
2. 用 systemd 重启服务，核对应用进程已经更换。用新会话登录，按原标识读取同一个项目。
3. 停止服务并卸载测试盘，保留系统盘上的 `/data` 目录。尝试启动，核对拒启原因、进程状态及底层目录内容。
4. 换上具有相同目录布局、UUID 不同的 ext4 文件系统，再次验证拒启。核对错误盘上的内容未被应用改写。
5. 挂回原盘，重新启动并登录，读回原项目。检查运行包与演练报告中的提交、源码树和归档摘要一致。

作业成功后，在本次联调包产物中查看 `systemd-vm-report.json`。失败时查看对应步骤与阶段标记，保留原始作业记录。业务数据、账号密码和登录令牌留在临时虚拟机内。

本页验证服务级重启。接着在同一 VM 执行[HTTPS 入口与发布切换](integration-entry-release.md)，额外生成 `entry-release-report.json`，不重复构建另一套应用包。整机重启后的开机挂载、集团实际入口与证书、后台任务中断恢复及真实服务器部署另行验收。[运行包与第一批备份恢复演练](integration-release.md)
