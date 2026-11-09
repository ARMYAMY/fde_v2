# FDE 的 IP HTTPS 入口

目标地址为 `https://8.134.221.142:18890`。18890 由 Caddy 接收 HTTPS，FDE 应用只监听同机回环地址。业务端口可以保持 18890；证书验证另用 80。此目录不含私钥，不会在应用启动时自动启用。

## 共享服务器优先采用宜运方式

若没有现成受信任的 IP 证书，且 80、443 由其他应用使用，采用宜运的 Caddy 内部证书。此方式只接管 FDE 的 18890。无需接管 80、443，无需修改其他站点或服务器管理密码。

- 三个配置文件放在同一目录，在下文环境变量中另设 `FDE_TLS_CONFIG=tls-internal.caddy`。省略 `FDE_CERT_CHAIN` 和 `FDE_CERT_KEY`。使用独立的 FDE 网关服务账号、持久化数据目录和本机管理端口。保护并加密备份网关证书机构数据。Caddy 为该 IP 自动签发并续期站点证书。
- 从该实例的 `pki/authorities/local/root.crt` 取得**根证书公钥文件**，由 IT 核对 SHA-256 指纹后分发至试点设备的信任库；先用两台设备验证。服务端的 root.key、intermediate.key 和站点私钥留在受限目录。FDE 独立的根证书需要单独信任。若团队设备无法导入此根证书，请使用下面的已受信任证书方案。
- 默认配置使用外部证书文件。从公司取得现成的受信 IP 证书可直接接入。如果要新签发公有证书，只有已获授权的独立验证入口才能执行以下 Certbot 流程。共享站点没有安排时选内部证书，跳过签发步骤。

## 切换前

1. 核对该 IP 归属、端口占用、云安全组、主机防火墙、磁盘余量和当前 FDE 服务管理方式。以下示例的内部应用端口为 18990、Caddy 管理端口为 21990，两者必须空闲且只监听回环地址。18891 和 18895 不参与切换。保留原服务启动参数和网关配置。
2. 使用该 IP 专属、带 IP SAN 的受信任证书。若使用 Let's Encrypt 短期 IP 证书，Certbot 5.4 或更新版本可用 webroot 验证。请在**经运维单独授权的验证入口**仅提供 `/.well-known/acme-challenge/` 静态文件，验证目录例如 `/var/lib/fde-acme`。没有授权或无法从公网访问 80 时，先保持现网，改用公司发放且全员设备已信任的 IP 证书。避免占用现有其他站点的端口。
3. 先用 staging 和独立的测试证书名跑通，再用正式 CA。示例命令在服务器运行。用负责运维联系人的邮箱完成 Certbot 注册。

```sh
certbot certonly --staging --cert-name fde-ip-staging --preferred-profile shortlived \
  --webroot -w /var/lib/fde-acme --ip-address 8.134.221.142
certbot certonly --cert-name fde-ip --preferred-profile shortlived \
  --webroot -w /var/lib/fde-acme --ip-address 8.134.221.142
```

启用 Certbot 定时续期（每日至少两次检查），实测 `certbot renew --cert-name fde-ip --dry-run`。为正式证书配置续期成功钩子，使用服务相同的环境执行 `caddy reload --force --config /etc/fde-https/Caddyfile --address 127.0.0.1:21990`。确保 Caddy 服务用户能读取该证书及私钥，只有必要进程能读私钥。观察实际对外证书的到期时间，剩余 48 小时未续期时告警。短期 IP 证书约六天有效。[Certbot 官方说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot/)

## 网关配置及验证

在独立网关服务环境中设置以下值，安装本目录的 Caddyfile 和两个 .caddy 文件，然后执行 `caddy validate --config /etc/fde-https/Caddyfile`。现有全机网关若已在使用，只经其负责人评审后合入对应站点，保留它原有的全局配置。

```ini
FDE_PUBLIC_IP=8.134.221.142
FDE_HTTPS_PORT=18890
FDE_APP_PORT=18990
FDE_CADDY_ADMIN_PORT=21990
FDE_CERT_CHAIN=/etc/letsencrypt/live/fde-ip/fullchain.pem
FDE_CERT_KEY=/etc/letsencrypt/live/fde-ip/privkey.pem
```

- **预演**。先在隔离环境使用虚构数据库、附件目录和测试账号。验证 HTTPS 登录、首次改密、项目保存、附件往返和虚构资料 AI 整理。验证浏览器无证书警告、代理转发上传、明文请求不能办理业务以及后台端口未对外开放。
- **备份**。低峰提前通知保存工作并等待上传、AI 作业结束。备份应用版本、服务环境、附件和网关配置。使用发布包内的 `backup-sqlite.js`，明确指定 `SOURCE_DATABASE_PATH`、全新 `BACKUP_DATABASE_PATH`，将副本在独立路径恢复并检查完整性。保留副本访问控制并确认磁盘足够。
- **切换**。如同时发布个人中心，先对明确指定的 `DATABASE_PATH` 运行 `node migrate-password-change.js`。停止**单个 FDE 应用实例**后沿用原数据库、附件目录、应用密钥和服务账号，增加 `FDE_BIND_HOST=127.0.0.1` 与 `PORT=18990` 后启动，再启动网关接管 18890。应用包必须包含 FDE_BIND_HOST 支持。勿并行启动两套连接生产数据库的后台任务。
- **验收**。核对监听地址、可信证书和 IP，使用试点账号确认业务读写。用普通浏览器打开上述 HTTPS 地址；原 HTTP 书签需要换成 HTTPS，浏览器会要求重新登录。不向明文旧地址提交密码。第二台设备复查信任链。观察登录失败、上传错误、网关 5xx 及剩余证书有效期。
- **回退**。数据库迁移仅加列。保留已发生的改密和新业务数据。应用回退仍保持 HTTPS 和回环上游；回退的应用若尚不支持指定监听地址，须先在主机及云防火墙验证后端端口仅本机可达。旧应用不执行强制改密，恢复期间仅开放给运维或在网关显示维护页，再修复后开放。证书异常先维护，不引导同事忽略证书告警或在 HTTP 输入密码。
