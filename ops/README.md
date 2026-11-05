# FDE 分批部署与验收

2026-11-05：用户选择先完成代码和测试，暂缓生产切换。下列配置尚未安装到服务器，不能把文件存在视为运行验收通过。禁止自动清理磁盘、数据库或历史备份。

## 当前门槛与发布边界

生产审查基线 a262056042d6fff12d92ad3b95bccfff0bf01d44，18890；18891 和其他产品保持原样。实施时重新核实 PID、启动路径、构建 SHA256、数据库、附件根路径、端口和当前版本。根盘约 92% 使用、1.63GiB 余量是本次只读快照；当前不满足操作后至少 4GiB 且占用不超过 80% 的门槛。FDE 目录不足 1GiB，单独清理 FDE 无法补齐约 2.6GiB 缺口。磁盘整理须由用户按清单人工处理。本目录没有删除脚本。

## 1. 业务补丁

先在现有运行环境兼容构建上验证权限、任务、阶段、AI 批次；权限候选必须有虚构数据复现和修复后测试。所有发布以前一版完整可运行构建为回退单元，发布前额外执行 pre-release 一致性备份。回滚应用不能恢复旧数据库覆盖发布后新增数据。本文的最终构建目标为 Node 24，不能直接交给线上 Node 20；分批投产时应单独构建并验收业务补丁的 Node 20 过渡包，或把业务补丁与新运行时的切换明确记为一个经隔离验收的批次。

## 2. Node 24 与专用目录

CI Dockerfile 已锁定 Node 24 镜像摘要；以验证通过的 release-manifest.json 的 node 精确版本为准，并校验官方二进制 SHASUMS。只安装到 /opt/fde/node-<精确版本>，不替换 /usr/local/node20，不更改其他服务 PATH。Node 24 维护状态参见 https://nodejs.org/en/about/previous-releases 。

在与服务器 OS/架构/GLIBC 匹配的隔离构建环境，使用发布对应 pnpm-lock.yaml 和 pnpm 9.15.9 准备专用 node_modules；better-sqlite3 必须针对新运行时重建，pdfjs-dist、@napi-rs/canvas、tesseract.js 与词库用锁文件版本。记录 process.version、process.versions.modules 和每个外置依赖实际版本/原生文件哈希。不能复用旧服务器 node_modules。先验收数据库读写、PDF/图片解析、后台任务、退出/重启，再创建 /opt/fde/node 指向已验证版本。旧 Node＋旧依赖＋旧构建配套保留。

创建无登录 fde 用户与组；/srv/fde/releases/<commit> 和 /opt/fde 为 root 所有且 fde 只读。/srv/fde/data、/srv/fde/tmp、/srv/fde/backups 为 fde 所有 0700。/srv/fde/current 指向已验收版本；数据库与附件使用备份/复制移入新目录，不移动或删除原始文件、不放宽 /root。停止旧进程后的最终一致性备份才能用来切换，防止拷贝期间新增资料遗漏。

app.env.example 只提供非敏感路径。先在受限文件 /etc/fde/app.env 中复制已核对的现网配置；文件 root:root 0600，由 systemd 加载。PROJECT_DOCUMENT_PARSER_PATH 使用新发布版本的解析器文件。禁止在命令行、启动脚本、release manifest 或日志中写入密钥。SSH/模型密钥轮换另行维护：先验证替代登录或新密钥再撤旧值，本次不自动轮换。

安装 fde.service、journald@fde.conf 前执行 systemd-analyze verify；确认该系统支持 LogNamespace。专用 journal 容量128MiB，避免改变其他应用日志策略。隔离环境验证：fde 能读写数据库/附件/tmp，但不能写代码、读取 /root 其他服务、写备份目录（应用单元仅只读）；异常退出自动重启；5次/300秒失败触发上限。禁止在生产故意崩溃。/health/live 仅进程响应，/health/ready 查询 SQLite，失败503；模型离线不影响两者。

切换前核实18990空闲，低使用时段停止旧 watchdog，再停止它所管理的旧Node（用核实过的PID，不能按宽泛名称pkill）；确认旧 watchdog 不会再拉起。随后启动唯一 fde.service。旧 watchdog 保留为回退材料但不启用。回退也必须先停止新管理者，再恢复旧管理者；不能同时管理同一端口。

## 3. 本机一致性备份

安装 backup.env.example 为 /etc/fde/backup.env（不含应用密钥），安装 fde-backup.service/timer。北京时间每日03:00执行。定时单元用 `/usr/bin/flock --nonblock /srv/fde/tmp/backup.lock`；发布前手工调用也须使用相同前缀和锁路径，锁冲突应直接退出。源数据库通过 SQLite 只读连接访问；备份单元仍允许数据目录写入，以便 SQLite 必要时创建 WAL 协调文件。备份完成后仅将副本转为 DELETE 模式，便于应用从只读挂载验证，不改变源库 WAL 设置。

CLI：`node backup-workspace.js daily` / `pre-release` 创建新目录，`inventory` 仅列出保留/人工整理建议，`verify <绝对备份目录>` 全量验证，`restore <备份目录> <不存在的恢复目录>` 恢复。需要 backup.env 中路径与 FDE_RELEASE_MANIFEST，不会从应用.env加载密钥。创建失败保留不完整目录供定位，绝不覆盖旧备份。最近7个日备份、2个发布前备份受保护；其余只有建议，没有自动删除。

先用虚构数据库+附件做恢复演练：保留未checkpoint的WAL提交，恢复后核对数据和附件；缺文件/坏文件/坏DB、磁盘不足不能成功；失败不能更新成功时间；已有目录不得覆盖。最后在独立目录恢复一份真实备份并进行授权只读验收，记录备份ID、版本、哈希、数量与验证时间，不导出客户正文。管理员“用户管理/运行保障”显示26小时未成功、空间不足、未完成备份及证书异常。清单会校验备份完整性，随数据增长需将验证移入后台缓存，当前不扩展备份平台。本机备份不防整盘/整机丢失。

## 4. IP HTTPS 与续期

当前旧 certbot 1.21.0 不支持该流程。独立安装 Certbot >=5.4 到 /opt/fde-certbot，不修改其他站点证书工具。官方说明：https://letsencrypt.org/2026/03/11/shorter-certs-certbot 。

仅在现有80端口IP虚拟主机增加 nginx-acme-location.conf 中的 location；现有 server 级 return 应移入 location / 并保持原跳转目标。保存原配置，nginx -t 后平滑加载；核对原443网站、18891仍正常。不得使用 standalone 模式抢占80端口。

先暂存验证：使用独立 staging config/work/log目录运行 certbot certonly --staging --preferred-profile shortlived --webroot --webroot-path /var/lib/fde-acme --ip-address 8.134.221.142。须补 --agree-tos 和实际运维邮箱（不编造联系方式）。成功后以正式目录 /etc/fde-acme、/var/lib/fde-acme-state、/var/log/fde-acme 和 --cert-name fde-ip 去掉 --staging 签发。安装 root 所有 renew-deploy.sh，验证证书SAN IP、信任链、有效期和私钥权限；执行同配置 certbot renew --dry-run 验证HTTP-01路径。未通过则不改18890入口。

首次正式签发验证通过后，用 `install -m 0644 /etc/fde-acme/live/fde-ip/fullchain.pem /etc/fde/public-certificate.pem` 初始化公开证书副本；不复制私钥、不等待首次续期才显示证书状态。

Node只监听127.0.0.1:18990后，安装 nginx-fde.conf 接管18890。浏览器访问 https://8.134.221.142:18890 无证书警告，验证真实登录、上传下载（选可丢弃的虚构资料）；HTTP页面跳308，HTTP /api 和写入均426，不能跳转重放口令；从外部18990无法连接。代理覆盖X-Real-IP，应用只信loopback；X-Forwarded-For无权限。限流每次tRPC业务调用生效。

安装 fde-cert-renew.service/timer，每日两次检查六天证书；续期签发失败保留旧证书，成功后仅 nginx -t 通过才 reload；公网TLS再检查序列号与SAN。验证timer下次执行时间、journal失败可见及48小时告警。上线后首次实际自动续期成功仍是验收项，不能由dry-run替代。保留其他站点原配置/证书与18891。

## 待执行验收记录

逐项记录时间、构建commit、运行时/依赖、执行者、命令退出码、恢复/回退路径：磁盘门槛；Node24原生依赖；专用账号目录权限；systemd退出重启和上限；正常HTTP与SQLite503；定时备份及真实独立恢复；证书签发、dry-run和首次自动续期；浏览器登录/文件流程；其他站点和18891。以上在用户暂缓生产期间均不得宣称已验收。
