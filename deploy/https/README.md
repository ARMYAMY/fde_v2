# FDE 的 IP HTTPS 入口

目标地址为 `https://8.134.221.142:18890`。18890 由 Caddy 接收 HTTPS，FDE 应用只监听同机回环地址。内部证书不占用 80 或 443。此目录不含私钥，不会在应用启动时自动启用。

## 共享服务器优先采用宜运方式

若没有现成受信任的 IP 证书，且 80、443 由其他应用使用，采用宜运的 Caddy 内部证书。此方式只接管 FDE 的 18890。无需接管 80、443，无需修改其他站点或服务器管理密码。

- 三个配置文件放在同一目录，在下文环境变量中另设 `FDE_TLS_CONFIG=tls-internal.caddy`。省略 `FDE_CERT_CHAIN` 和 `FDE_CERT_KEY`。使用独立的 FDE 网关服务账号和持久化数据目录。管理接口使用 Unix 套接字，父目录只允许该服务账号访问。保护并加密备份网关证书机构数据。Caddy 为该 IP 自动签发并续期站点证书。
- 从该实例的 `pki/authorities/local/root.crt` 取得**根证书公钥文件**，由 IT 核对 SHA-256 指纹后分发至试点设备的信任库；先用两台设备验证。服务端的 root.key、intermediate.key 和站点私钥留在受限目录。FDE 独立的根证书需要单独信任。若团队设备无法导入此根证书，请使用下面的已受信任证书方案。
- 默认配置使用外部证书文件。从公司取得现成的受信 IP 证书可直接接入。如果要新签发公有证书，只有已获授权的独立验证入口才能执行以下 Certbot 流程。共享站点没有安排时选内部证书，跳过签发步骤。

## 切换前

1. 核对该 IP 归属、端口占用、云安全组、主机防火墙、磁盘余量和当前 FDE 服务管理方式。确认内部应用端口 18990 空闲。用专属服务账号创建 /run/fde-caddy（属主为该账号，权限 0700，可用 systemd RuntimeDirectory 和 RuntimeDirectoryMode=0700）；网关创建 admin.sock，权限 0600。记录 18891、18895、18896 当前监听进程及启动时间，以便切换前后比对。保留原服务启动参数和网关配置。
2. 选内部证书时，跳过本节的公有证书签发和续期步骤。自备证书须在 IP SAN 中包含工作台的 IP。若使用 Let's Encrypt 短期 IP 证书，Certbot 5.4 或更新版本可用 webroot 验证。请在**经运维单独授权的验证入口**仅提供 `/.well-known/acme-challenge/` 静态文件，验证目录例如 `/var/lib/fde-acme`。没有授权或无法从公网访问 80 时，先保持现网，改用公司发放且全员设备已信任的 IP 证书。避免占用现有其他站点的端口。
3. 先用 staging 和独立的测试证书名跑通，再用正式 CA。示例命令在服务器运行。用负责运维联系人的邮箱完成 Certbot 注册。

```sh
certbot certonly --staging --cert-name fde-ip-staging --preferred-profile shortlived \
  --webroot -w /var/lib/fde-acme --ip-address 8.134.221.142
certbot certonly --cert-name fde-ip --preferred-profile shortlived \
  --webroot -w /var/lib/fde-acme --ip-address 8.134.221.142
```

启用 Certbot 定时续期（每日至少两次检查），实测 `certbot renew --cert-name fde-ip --dry-run`。为正式证书配置续期成功钩子，使用服务相同的环境执行 `caddy reload --force --config /etc/fde-https/Caddyfile --address unix//run/fde-caddy/admin.sock`。确保 Caddy 服务用户能读取该证书及私钥，只有必要进程能读私钥。观察实际对外证书的到期时间，剩余 48 小时未续期时告警。短期 IP 证书约六天有效。[Certbot 官方说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot/)

## 网关配置及验证

在独立网关服务环境中设置以下值，从校验过的合并版本发布包 https/ 安装 Caddyfile、两个 .caddy 文件和 check.py，然后执行 `caddy validate --config /etc/fde-https/Caddyfile`。此次只使用 FDE 专属网关，并将配置及数据目录与其他服务分开。

```ini
FDE_PUBLIC_IP=8.134.221.142
FDE_HTTPS_PORT=18890
FDE_APP_PORT=18990
FDE_ADMIN_SOCKET=/run/fde-caddy/admin.sock
FDE_GATEWAY_MODE=maintenance
FDE_CERT_CHAIN=/etc/letsencrypt/live/fde-ip/fullchain.pem
FDE_CERT_KEY=/etc/letsencrypt/live/fde-ip/privkey.pem
```

- **预演**。先在隔离环境使用虚构数据库、附件目录和测试账号。验证 HTTPS 登录、首次改密、项目保存、附件往返和虚构资料 AI 整理。验证浏览器无证书警告、代理转发上传、明文请求不能办理业务以及后台端口未对外开放。
- **备份**。低峰提前通知保存工作并等待上传、AI 作业结束。备份应用版本、服务环境、附件和网关配置。使用发布包内的 `backup-sqlite.js`，明确指定 `SOURCE_DATABASE_PATH`、全新 `BACKUP_DATABASE_PATH`，将副本在独立路径恢复并检查完整性。保留副本访问控制并确认磁盘足够。

## 18890 首次切换

1. 确认当前生产版本为 `8621c85`。核对新包清单里的 `https/` 文件哈希。预先在独立恢复目录准备旧版发布文件、对应的 public/ 与解析器，使用包内 `https/recovery-8621c85/boot.js` 作为该目录的入口。它由原版固定提交构建，仅将监听地址固定为回环。保留原生产目录和原始备份。在数据库副本上先验证恢复入口能启动。
2. 得到维护窗口确认，核对没有上传、AI 作业和其他写入。记录 FDE 后端及专属 watchdog 的 PID、启动时间、入口和环境；先停止这个 watchdog，再停止这个后端，确认 18890 已释放。旧切换脚本按 18890 寻找 Node，不适用于这次切换。不要根据端口号终止进程。
3. 以 maintenance 模式启动专属 Caddy，执行下文维护检查。内部证书模式为检查进程设置 `FDE_CA_FILE` 指向已核对指纹的根证书。执行发布包的 `DATABASE_PATH=实际数据库 node migrate-password-change.js`。沿用 FDE 数据、附件和应用密钥，以 `FDE_BIND_HOST=127.0.0.1 PORT=18990` 启动**一个**新后端。
4. 先运行 backend 检查；新的 FDE 守护配置只监督已核实入口的子进程和内部地址 18990。确认恢复或重启时也继承上述端口、绑定地址及原解析器设置。启用更新后的专属守护；始终只保留一个后端。维护页正常但后端未就绪时不开放。
5. 以网关服务账号和当前服务环境执行下列重载。把成功的模式同时保存到专属服务环境中，确保服务重启后仍符合当时的维护状态。live 检查要求 Node 和 Caddy 分别拥有预期端口，并实际验证内外两条路径。两台试点电脑另行验证证书信任、登录改密、文件上传和项目保存；比对邻近端口的原进程及可用性。

```sh
python3 check.py maintenance --gateway-pid "$FDE_GATEWAY_PID"
python3 check.py backend --app-pid "$FDE_BACKEND_PID"
FDE_GATEWAY_MODE=live caddy reload --force --config /etc/fde-https/Caddyfile --address unix//run/fde-caddy/admin.sock
python3 check.py live --app-pid "$FDE_BACKEND_PID" --gateway-pid "$FDE_GATEWAY_PID"
```

这两个 PID 取自专属服务管理器或刚启动的已核实子进程。切换后的守护程序不得沿用旧脚本的 `listener(18890)==nodepid` 检查。公网 HTTPS 检查失败时先处理网关，不能据此反复重启后端。

## 公网验收和酒店端口保护

切换前，由能读取监听进程信息的运维账号在服务器记录一次 `python3 hotel-ports.py > hotel-before.json`。把记录放在本次新建的备份目录。脚本要求酒店的 443、18898、18899 全部在监听，并记录地址、套接字、进程 PID 和启动时间。切换后及任何回退后都运行 `python3 hotel-ports.py --compare hotel-before.json`。另请酒店负责人提供各端口原有的只读业务检查地址或方式，切换前后各查一次可用性。任一项异常，暂停 FDE 切换并联系负责人。全程保留酒店网关、进程、防火墙和证书配置。

本机 `live` 通过后，在服务器外、使用团队实际访问网络的电脑上运行下面的命令。提供此次发布包里的清单；内部证书模式还需要已核对指纹的根证书。该模式直接访问公网地址，检查 TLS 信任、首页内容与发布清单一致以及健康接口返回正常。公网未通过时分别检查证书和网络入口，保留内部探测结果。

```sh
export FDE_PUBLIC_IP=8.134.221.142 FDE_HTTPS_PORT=18890
# 内部证书场景设置 FDE_CA_FILE 为已核验的根证书路径。
python3 check.py public --manifest release-manifest.json
```

最后用两台团队电脑的浏览器打开 `https://8.134.221.142:18890/#/login`，确认无证书警告，用测试账号登录并打开测试项目。记录测试时间、访问网络和结果。CI 在隔离网络里覆盖命令逻辑；正式公网入口和设备信任在维护窗口验收。

## 启动失败或验收失败

1. 立即将专属网关服务环境改回 maintenance，以相同配置重载并执行 maintenance 检查，确认 HTTPS 返回维护状态 503。若重载失败且无法确认维护页，先停**本次专属网关**，保持入口关闭；证书或端口异常时不恢复公网 HTTP。
2. 停新版专属守护，再停它拥有的新后端，确认 18990 空闲。沿用最新数据库、附件和应用密钥，从已验证的恢复目录启动回环后端，用 backend 检查确认监听者和业务健康。验证已改密码仍能登录，再恢复指向该入口的专属守护。切换期间不做整库覆盖。
3. 首次切换的旧版没有强制改密，因此恢复后公网继续显示维护页，运维可在回环验证。若恢复后端也未就绪，保持维护并报告，不启动第二个实例。修复后用同时支持 HTTPS 和首次改密的版本重新验收，再开放给成员。

