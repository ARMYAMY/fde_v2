# FDE 运维手册

| 对象 | 2026-11-26 已核实快照（本轮未复核服务器） | 后续管理方式 |
| --- | --- | --- |
| 主机与 SSH | `203.0.113.10:33822`；现有运维账号 root | 普通成员不共享 root 私钥 |
| 线上测试入口 | http://203.0.113.10:33828/ → Apache 80 → 3000 | 沿用当前入口 |
| 主服务与代码 | `fde-v2.service`；`/opt/example/fde_v2/dist/` | 过渡期保持运行目录 |
| 运行清单 | `/opt/example/fde_v2/dist/release-manifest.json` | 以清单和实际文件摘要判版 |
| 当前应用基线 | `8c1857ea87424797f49cb9563684fca9189b4419` | [当日发布摘要](../../docs/team/DEPLOYMENT_BASELINE.md) |
| 主配置 | `/opt/example/fde_v2/.env` | 保留现有配置，不进 Git |
| 主数据库 | `/opt/example/fde_v2/fde_training.db` | 不随源码发布；一致性备份 |
| 主附件 | 未显式设置 PROJECT_FILE_ROOT；默认 `/root/fde-app-dev/project-files/` 当前不存在；写入开关 false、记录 0 | 开启前先确定持久化与备份，不因目录缺失判为故障 |
| 主日志 | `/opt/example/fde_v2/app.log` | 查看后脱敏留证 |
| 运行 Node | `/root/.nvm/versions/node/v24.14.1/bin/node`；Linux ARM64 | 原生依赖按候选验证 |
| 预览服务 | `fde-v2-8888.service`，8888；`/opt/example/merge-20261116/` | 历史预览，未登记为共享联调基线 |
| 预览数据与日志 | `/opt/example/merge-20261116/runtime-8888/` 下 `fde_training.db`、`project-files/`、`app.log` | 不动，不给新任务默认复用 |
| 定时数据库备份 | `fde-db-backup.timer`；脚本 `/opt/example/ops/fde-db-backup.sh`；输出 `/root/backup/fde-db/` | 不改定时器，不为 SOP 另建任务 |
| 最近完整恢复点 | `/opt/example/.fde-release-backups/main-8c1857e-20261126-144524/` | 旧 `/opt/example/fde_v2/backups/` 也保留 |
| 最近发布记录 | `/opt/example/.fde-release-prep/20261126-main-8c1857e/deployment-20261126-144524/deployment-record.json` | 保留实际记录，不移动历史证据 |
| 目标管理区 | `/opt/example/fde/` 尚不存在 | 创建与访问权限另按任务授权实施 |

表格为 2026-11-26 快照，本轮工程基础任务未连接服务器，不能把“当前／最近／尚不存在”等表内描述当作实时状态。操作前重新核对。先读[开发流程](../../docs/team/GIT_WORKFLOW.md)。本手册提供已核实路径、命令示例和顺序，不表示已执行目录初始化，也不是后续发布授权。

## 创建任务工作树

先核对[流程启用状态](../../docs/team/GIT_WORKFLOW.md#基线与任务)。Issue #112 引导 PR 与 main 回流的 CI 通过并登记后，普通任务统一从最新 dev-architecture 出发；尚未登记前按本 Issue 明确的基线执行。先确认负责人、范围和验收，再查现有分支与工作树，避免重复任务。没有服务器路径权限时，在个人本机克隆中用同一 Git 流程；不要为用工作树而开放整个 `/root`、共享 root 私钥或增加 Docker/sudo 权限。

获准后由运维一次性初始化目标区。以下为 Bash 示例，先核对管理根目录不存在；认证失败保留现场，不能覆盖重试：

```bash
set -euo pipefail
management_root=/opt/example/fde
test ! -e "$management_root" || { printf '目标已存在，先核对归属\n'; exit 1; }
umask 077
mkdir "$management_root"
git clone https://github.com/ARMYAMY/fde_v2.git "$management_root/source"
git -C "$management_root/source" switch --detach origin/dev-architecture
mkdir -p "$management_root/worktrees" "$management_root/dev-environments" "$management_root/releases" \
  "$management_root/environments/main" "$management_root/.deployment/records" "$management_root/.deployment/backups"
```

完整目标结构如下。创建目录不等于联调已就绪；`environments/main/` 这一阶段不启用：

```text
/opt/example/fde/
├── source/                   普通 Git 克隆，维护基线和工作树，不运行主服务
├── worktrees/                每人每项任务的独立源码
├── dev-environments/         按需登记独立配置、数据库、附件与日志
├── releases/                 完整 SHA / 构建号，对应不可变发布包
├── environments/main/        后续接管配置、持久化数据与运行入口
└── .deployment/
    ├── records/              发布、配置版本、验证和验收记录
    └── backups/              受限恢复点；另需独立备份副本
```

固定入口保持分离 HEAD，不直接在 main 或 dev-architecture 开发。流程启用后，每个普通任务从刚获取的 dev-architecture 创建不同分支，记录完整基线 SHA；工作树只能隔离源码：

```bash
set -euo pipefail
entry=/opt/example/fde/source
task_branch=${task_branch:?先设置 codex/账号-Issue编号-描述}
[[ "$task_branch" =~ ^codex/[a-z0-9][a-z0-9-]+$ ]] || exit 1
test -d "$entry/.git"
test -z "$(git -C "$entry" status --porcelain)" || { printf '入口存在改动，先协调\n'; exit 1; }
task_tree="/opt/example/fde/worktrees/${task_branch//\//-}"
test ! -e "$task_tree"
git -C "$entry" worktree list
git -C "$entry" fetch --no-tags origin refs/heads/dev-architecture:refs/remotes/origin/dev-architecture
base=$(git -C "$entry" rev-parse --verify 'refs/remotes/origin/dev-architecture^{commit}')
git -C "$entry" worktree add -b "$task_branch" "$task_tree" "$base"
git -C "$task_tree" status --short --branch
printf '基线=%s\n目录=%s\n' "$base" "$task_tree"
```

先记录基线 SHA、分支、目录和 Issue，再检查 Git 身份后修改；个人 GitHub 认证不写进 URL 或脚本。普通 PR 回 dev-architecture，集成验收后另开晋级 PR 到 main。一次性规则引导和 main 紧急修复按开发流程的例外基线登记，不修改这些普通任务示例来绕过集成。合并后只登记可回收，保留证据，不自动删除目录。Windows 操作见[第一次试跑](../../docs/team/SOP_TRIAL.md)。

## 运行和验证

先判断是否确需服务：文档不启动实例、不安装依赖；常规功能调试才申请已验收的联调环境；迁移、故障或必须并行的候选使用独立数据和端口。本轮没有部署或验收共享测试实例，长期集成分支的建立不等于已有运行环境。后续登记实例时锁定 dev-architecture 完整 SHA，不能自动复用当前公网主服务、主库或 8888。

环境目录按 `[环境名]/.env`、`data/db/`、`data/project-files/`、`logs/` 放配置和数据，源码仍在 worktree。用[环境清单](templates/environment.example.json)记录负责人、Issue、完整 SHA、端口、Node/pnpm、数据路径、启停方式和副作用开关，验证后才置 ready。

先由环境负责人准备干净依赖与合成空库，再按[开发环境说明](../../docs/local-dev-workflow.md)启动。显式设置 DATABASE_PATH、PROJECT_FILE_ROOT、APP_SECRET、独立端口及所有相关 Worker/外部调用开关；不复制主库或主密钥。CI 工具链为 Node 24、pnpm 9.15.9，其他已批准开发环境在清单记录实际版本，不能照抄旧文档盲目升级。

下面只演示在任务目录启动已准备好的开发环境；主服务的 3000 和 8888 不可用于服务器任务：

```bash
set -euo pipefail
dev_env=${dev_env:?填入已登记的独立开发配置绝对路径}
dev_port=${dev_port:?填入已登记且空闲的开发端口}
[[ "$dev_port" =~ ^[0-9]+$ ]] && (( dev_port > 1024 && dev_port < 65536 ))
test "$dev_port" != 3000 && test "$dev_port" != 8888
test -f "$dev_env" && test -d node_modules && test -f scripts/dev-watch.mjs
DOTENV_CONFIG_PATH="$dev_env" node --env-file="$dev_env" scripts/dev-watch.mjs --host 127.0.0.1 --port "$dev_port" --strictPort
```

端口占用先查归属，不能用 `--take-port` 或按 node/vite 名称杀进程。前台任务用 Ctrl+C 停止并核对本任务 PID。源码工作树隔离不代表外部系统隔离，真实 AI、GitHub 写入或后台任务只有在该任务明确允许时才开启。

主环境只读检查示例：

```bash
systemctl show fde-v2.service fde-v2-8888.service --property=Id,MainPID,ActiveState,WorkingDirectory,ExecMainStartTimestamp
ss -lntp
curl --fail --max-time 10 http://127.0.0.1:3000/api/trpc/ping
curl --fail --max-time 10 http://127.0.0.1:8888/api/trpc/ping
tail -n 80 /opt/example/fde_v2/app.log
```

日志含内部信息，只向有权限人员查看，提交前脱敏。访问受限预览可在本机建立隧道，先核对本机 18888 空闲，保持终端开启后访问 http://127.0.0.1:18888/：

```powershell
ssh -i "$env:USERPROFILE\.ssh\id_ed25519" -p 33822 -N -o StrictHostKeyChecking=yes -o ForwardAgent=no -L 18888:127.0.0.1:8888 root@203.0.113.10
```

正式检查在 [CI](../../.github/workflows/test-foundation.yml)执行，[测试说明](../../tests/README.md)定义范围。功能按风险补异常、越权、重复提交、并发和依赖失败；UI 按[视觉规范](../../docs/ui-design-spec.md)验收。文档核对内容、链接、命令语法、`git diff --check` 和暂存差异即可，不把文档检查称为应用测试。

## 备份、发布和恢复

1. 先确认本次授权、目标、维护窗口、执行人和验收人，读取清单而非仅看旧目录 Git HEAD。文档 PR 合并不自动重启应用。main 文档提交前进而运行包仍是先前应用 SHA 时，应记录差异是文档，不能伪称已部署最新完整提交。
2. 先记录 dev-architecture → main 晋级 PR 及集成验收，再锁定实际 main 合入提交，在 Actions 手工运行 `Isolated test foundation`，保持 rollback_only=false。工作流只在 main 手工触发并检查成功后生成 `production-release-完整SHA` 附件；PR/push 检查不会自动部署。核对该次 run 的 head SHA，若 main 已前进导致构建取到别的 SHA，不能当原候选使用。
3. 下载并验证发布包 SHA-256 与 release-manifest.json 全部文件，验证 ARM64、当前 Node、SQLite/OCR 等原生依赖。新流程归档到 `/opt/example/fde/releases/完整SHA/构建号/`；当前管理区未初始化时，记录实际受保护准备路径，不移动历史材料。不同产物不覆盖，包内不得放真实配置和数据。
4. 进入维护窗口前，记录主服务及其他应用的进程、启动时间、入口、配置和数据位置。备份旧运行包、Node/原生依赖、受限配置和一致数据库；附件按实际记录列清单并保留原件。新恢复点必须能解密数据库内凭据，配置哈希不能代替密钥恢复材料。
5. SQLite 用 Backup API；不能拼接写入中的 db/WAL/SHM 当备份。定时任务仅覆盖数据库，不能代替附件、配置、旧应用和运行依赖。现有脚本包含保留策略，不为演练直接运行其清理链路；独立创建恢复点，核对完整性、外键、摘要与可恢复性。
6. 按影响在隔离副本验证迁移重复执行、业务记录不变、新旧兼容、附件上传下载权限及联合恢复；独立副本仍应有不同故障域的受控副本，位置与恢复目标另行登记。同机多目录不算独立灾备。
7. 获准切换时仅停止 `fde-v2.service`，对齐写入截止点，再补最新一致备份。涉及迁移时先在停服副本上执行已演练工具，核验后按操作单提升；原数据库及现有 sidecar（WAL/SHM）另行保留，不能直接覆盖正在写入的数据库。无迁移的版本不替换业务库。
8. 保留原 dist 后，整体切入已校验的新 dist，保持 `.env`、数据库路径、附件路径、日志和 unit。依赖是否变更按清单单独核对，不能现场盲装；本次 8c1857e 复用了已有匹配依赖。不要从 Git 工作树复制整个目录或就地修补运行文件。
9. 仅启动主服务，仍监听 3000。不重启 Apache、8888、Docker 或其他应用，不执行包内历史 HTTPS 接管脚本；当前恢复材料必须使用现场旧包，不是包内历史 recovery-8621c85。
10. 发布后逐一核对实际 PID、入口、完整清单、公网 JS/CSS、API、登录、权限、后台任务和本次业务，同时复核其他应用。使用[发布记录模板](templates/release-record.example.json)，关联 Issue、PR、合入 SHA、构建摘要、配置引用、恢复点、时间和实际验收；真实秘密只留受保护位置。
11. 失败先保留现场并停止扩大变更，按已演练路径恢复旧运行包和匹配配置。若发布后有新写入，优先保留新库、评估只回退代码；恢复旧数据库需另确认兼容性、增量保全及授权。共享代码用反向提交经 PR 回退，不重写 main 历史。
12. 将成功、失败、部分完成、未执行及待验收分别记录。新管理区启用后的记录与恢复点放 `.deployment/records/`、`.deployment/backups/`；此前实际位置继续有效。当前可参考[当日基线](../../docs/team/DEPLOYMENT_BASELINE.md)。

具体切换操作单由获准执行者依据现场制定，不能把上面的顺序直接当通用一键脚本。包校验失败、并行操作、备份缺项、数据兼容未明或依赖不匹配时先保留现场补证据。

稳定后另立任务，才把持久化数据和配置接管至 `/opt/example/fde/environments/main/`，显式配置数据库与附件路径并处理 Worker 交接。Docker 也另立任务，先验证 ARM64 镜像、固定摘要、非 root 应用和独立数据，再决定切流。

发布后按开发流程将 main 通过 PR 回流 dev-architecture；冲突在专用同步任务分支解决，不在 main 混入未验收内容。main 和 dev-architecture 长期保留，晋级后不删除 head 分支，也先核对自动删分支设置。

历史目录、服务与备份不自动清理。禁止脚本批量删除文件或目录，只能用 Remove-Item 逐个明确文件删除；必须批量删除时先停止并让用户手动确认。
