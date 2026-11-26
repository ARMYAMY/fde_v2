# 第一次协作试跑

先等本 SOP PR #99 经非作者评审、检查通过后合入 `main`。这次只验证成员能否独立走通协作，不同时修改权限、初始化服务器或重新部署应用。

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
git -C $entry fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
if ($LASTEXITCODE -ne 0) { throw '获取 main 失败，先处理原因' }
$base = git -C $entry rev-parse --verify 'refs/remotes/origin/main^{commit}'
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

向 `main` 开 PR，正文用 `Refs #实际编号`，填写真实验证和剩余项。让非作者评审人核对最新提交及 CI；由维护者合并，再记录合入 SHA、验收结果后关闭 Issue。不要自行批准自己的 PR，也不要强推。

文档合并后服务仍运行原应用包，这是正常结果。先用[运维手册](../../scripts/local-ops/README.md)只读核对入口、当前版本和恢复点，填写一份“未执行发布”的操作单即可。

下一轮选低风险应用改动，才实际走“候选包 → 副本验证 → 新备份 → 获准切换主服务 → 线上验收”。不得为了完成演练而重启线上，后续发布另取对应授权。

## 结果记录

首次实际试跑完成后在此追加脱敏记录：Issue、基线完整 SHA、任务分支、PR、合入 SHA、检查结果、验收人、遇到的问题和未执行步骤。不要把密码、客户资料或本机私人路径贴进 Git。
