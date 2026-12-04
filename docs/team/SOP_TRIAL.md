# 第一次协作试跑

先核对[流程启用记录](GIT_WORKFLOW.md#基线与任务)。本清单用于 Issue #112 引导和回流完成后的普通任务流程，尚未登记启用前先按任务记录的基线执行。只验证协作，不修改权限、初始化服务器或部署应用；下方 Issue #108 历史快照保持原样。

## 选一个小任务

创建或认领一条文档 Issue，例如“完善第一次协作试跑记录”。范围只改本文件，在末尾追加一次匿名试跑结果。验收标准：记录真实基线、任务分支、修改文件、验证、PR、评审和合入 SHA；未做的发布步骤明确写未执行。不为演练关闭真实 Bug。

## 本机操作

使用自己的普通 Git 克隆。把 `entry` 填成其绝对路径，`issue` 填成实际编号；以下在 PowerShell 运行，不使用共享服务器 root 账号。

```powershell
$entry = Read-Host '个人克隆的完整路径'
$issue = Read-Host '本次真实 Issue 编号（仅数字）'
if ($issue -notmatch '^\d+$') { throw 'Issue 编号不正确' }
$entry = (Resolve-Path -LiteralPath $entry).Path
$branch = "codex/armyamy-$issue-sop-trial"
$tree = Join-Path (Split-Path $entry -Parent) "fde-worktrees/armyamy-$issue-sop-trial"
git -C $entry status --short
git -C $entry worktree list
git -C $entry fetch --no-tags origin refs/heads/dev-architecture:refs/remotes/origin/dev-architecture
if ($LASTEXITCODE -ne 0) { throw '获取 dev-architecture 失败，先处理原因' }
$base = git -C $entry rev-parse --verify 'refs/remotes/origin/dev-architecture^{commit}'
if ($LASTEXITCODE -ne 0) { throw '无法确认基线' }
if (Test-Path -LiteralPath $tree) { throw '目录已存在，先检查归属' }
git -C $entry worktree add -b $branch $tree $base
if ($LASTEXITCODE -ne 0) { throw '创建工作树失败' }
Set-Location -LiteralPath $tree
```

先记录 `$base`、`$branch`、`$tree`，再仅编辑本文件。将 `armyamy` 换成自己的小写账号；若已有别人修改，不在原目录切分支或暂存它们。

```powershell
git diff -- docs/team/SOP_TRIAL.md
git diff --check
git add -- docs/team/SOP_TRIAL.md
git diff --cached --check
git diff --cached --stat
git commit -m "docs: record SOP trial for issue #$issue"
git push -u origin $branch
git ls-remote origin "refs/heads/$branch"
```

每条命令成功后再往下走；失败先停止并记录。检查原有工作目录仍保留自己的改动。文档检查不用安装依赖或启动应用，也不运行本机测试/构建。

## PR 与验收

向 `dev-architecture` 开 PR，正文用 `Refs #实际编号`，填写真实验证和剩余项。让非作者评审人核对最新提交及 CI；由维护者合并，再记录合入 SHA、验收结果后关闭 Issue。不要自行批准自己的 PR，也不要强推。

文档合并后服务仍运行原应用包，这是正常结果。本轮直接记录“未执行发布”，不为文档试跑连接服务器。运行历史资料仅从[运维手册](../../scripts/local-ops/README.md)查阅；不要把快照当作实时状态。集成验收和晋级 main 的记录分别填写，两个长期分支不清理。

下一轮选低风险应用改动，才实际走“候选包 → 副本验证 → 新备份 → 获准切换主服务 → 线上验收”。不得为了完成演练而重启线上，后续发布另取对应授权。

## 结果记录

首次实际试跑完成后在此追加脱敏记录：Issue、基线完整 SHA、任务分支、PR、合入 SHA、检查结果、验收人、遇到的问题和未执行步骤。不要把密码、客户资料或本机私人路径贴进 Git。

### 2026-11-26：第一次文档试跑（Issue #108，创建 PR 前快照）

记录时点：创建 PR 前。任务已建立并认领，已从核验后的 main 创建独立工作树。本文保留当时实际完成的环节；后续 PR、CI、评审、合并及验收进度在 [Issue #108](https://github.com/ARMYAMY/fde_v2/issues/108) 留档，完成后由负责人补齐；未完成的环节不提前记为通过。

| 项目 | 实际记录 |
| --- | --- |
| 任务 | [#108：完成第一次 SOP 协作试跑并记录结果](https://github.com/ARMYAMY/fde_v2/issues/108)；关联总任务 #98 |
| 基线完整 SHA | `bd238dd6381bd76fd782a3d67872aceb2080fc95`，含已合入的 SOP PR #99 |
| 任务分支 | `codex/armyamy-108-sop-trial` |
| 源码隔离 | 在个人克隆中新建独立工作树；原工作区 8 处在途修改保留，不在原目录切换分支 |
| 修改范围 | 仅 `docs/team/SOP_TRIAL.md`，追加本记录，不修改原流程或业务代码 |
| 文档检查 | 检查相对链接、PowerShell 示例语法、范围门禁、git diff --check 和暂存差异；具体执行结果见 PR |
| PR 与远端提交 | 创建并校验后登记在本 Issue；提交编号不在该提交中循环自填 |
| CI | 以该 PR 最新提交的实际检查为准；未取得结果时不得写通过 |
| 非作者评审 | 待实际评审；由同事使用本人账号完成，不由作者或 AI 代批 |
| 合入 SHA 与验收人 | 待评审、检查通过并合并后，登记在本 Issue；当前未合并、未最终验收 |
| 发布演练 | 仅只读核对入口、版本和恢复点；未执行部署、备份恢复或服务重启 |
| 线上版本快照 | 2026-11-26 17:38（北京时间）仍为 `8c1857ea87424797f49cb9563684fca9189b4419`；主服务 active，ping 返回 200 |
| 恢复点核对 | 现有旧运行包、配置、Node/依赖与停服数据库备份材料存在；备份完整性 ok、外键异常 0。该检查不代表新做完整灾备演练 |
| 未执行步骤 | 服务器管理区初始化、权限变更、依赖安装、本机应用测试/构建、真实数据写入、应用发布、恢复及目录清理 |

本轮观察：SOP 文档合并后 main 的提交编号会前进，运行中的应用仍保持此前经过验证的版本。仅文档变化无需重新发布应用；记录时分别写清仓库基线和运行版本。服务器 `/opt/example/fde/` 当前尚未创建，试跑使用个人本机工作树。
