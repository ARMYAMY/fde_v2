import { useMemo, useState } from "react";
import {
  ExternalLink,
  GitBranch,
  Link2,
  RefreshCw,
  Unplug,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type Props = {
  projectId: number;
  projectVersion: number;
  canManage: boolean;
  onChanged: () => Promise<void>;
};

export function ProjectGithubPanel({
  projectId,
  projectVersion,
  canManage,
  onChanged,
}: Props) {
  const utils = trpc.useUtils();
  const repositories = trpc.githubIntegration.listRepositories.useQuery(
    { projectId },
    { retry: false }
  );
  const unmatched = trpc.githubIntegration.listUnmatchedEvents.useQuery(
    { projectId, limit: 50 },
    { retry: false }
  );
  const requirements = trpc.requirement.list.useQuery(
    { projectId },
    { retry: false }
  );
  const versions = trpc.delivery.listVersions.useQuery(
    { projectId },
    { retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery({ projectId }, { retry: false });
  const bind = trpc.githubIntegration.bindRepository.useMutation();
  const testConnection = trpc.githubIntegration.testConnection.useMutation();
  const sync = trpc.githubIntegration.syncNow.useMutation();
  const link = trpc.githubIntegration.confirmEventLink.useMutation();
  const unbind = trpc.githubIntegration.unbindRepository.useMutation();
  const [bindOpen, setBindOpen] = useState(false);
  const [linkingId, setLinkingId] = useState<number | null>(null);
  const [repoForm, setRepoForm] = useState({
    owner: "",
    name: "",
    defaultBranch: "main",
  });
  const [linkForm, setLinkForm] = useState({
    targetType: "delivery_version" as
      "requirement" | "task" | "delivery_version",
    targetId: "",
  });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const tasks = useMemo(
    () => [
      ...(plan.data?.phases.flatMap(phase => phase.tasks) ?? []),
      ...(plan.data?.unassignedTasks ?? []),
    ],
    [plan.data]
  );
  const targetOptions =
    linkForm.targetType === "requirement"
      ? (requirements.data ?? []).map(item => ({
          id: item.id,
          label: `${item.code} ${item.title}`,
        }))
      : linkForm.targetType === "task"
        ? tasks.map(item => ({
            id: item.id,
            label: `${item.code} ${item.title}`,
          }))
        : (versions.data ?? []).map(item => ({
            id: item.id,
            label: `${item.versionNo} ${item.name}`,
          }));

  const refresh = async () => {
    await Promise.all([
      utils.githubIntegration.listRepositories.invalidate({ projectId }),
      utils.githubIntegration.listUnmatchedEvents.invalidate({ projectId }),
      utils.delivery.listVersions.invalidate({ projectId }),
      utils.projectMemory.progressTimeline.invalidate(),
      onChanged(),
    ]);
  };
  const run = async (work: () => Promise<unknown>, success: string) => {
    setError("");
    setMessage("");
    try {
      await work();
      await refresh();
      setMessage(success);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
      return false;
    }
  };

  const currentEvent = unmatched.data?.find(item => item.id === linkingId);
  return (
    <Card className="border-slate-200">
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <GitBranch className="h-4 w-4" />
              GitHub代码同步
              <Badge variant="secondary">只读</Badge>
            </CardTitle>
            <p className="mt-1 text-sm text-slate-500">
              获取Commit、PR、Tag和Release，再人工关联到需求、任务或交付版本。
            </p>
          </div>
          {canManage && (
            <Button variant="outline" onClick={() => setBindOpen(true)}>
              <Link2 />
              绑定仓库
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {message && (
          <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">
            {message}
          </p>
        )}
        {error && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {repositories.isLoading ? (
          <p className="text-sm text-slate-400">正在加载仓库…</p>
        ) : !(repositories.data ?? []).length ? (
          <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">
            尚未绑定GitHub仓库。绑定后不会修改仓库内容。
          </p>
        ) : (
          <div className="space-y-2">
            {repositories.data?.map(repository => (
              <div
                key={repository.id}
                className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <strong>
                      {repository.owner}/{repository.name}
                    </strong>
                    <Badge variant="outline">{repository.defaultBranch}</Badge>
                    {repository.status === "archived" && (
                      <Badge variant="secondary">已停用</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {repository.syncState?.status === "failed"
                      ? `同步异常：${repository.syncState.lastError ?? "未知错误"}`
                      : repository.lastSyncedAt
                        ? `最后同步：${new Date(repository.lastSyncedAt).toLocaleString()}`
                        : "尚未同步"}
                  </p>
                </div>
                {canManage && repository.status === "active" && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        run(
                          () =>
                            testConnection.mutateAsync({
                              repositoryId: repository.id,
                            }),
                          "仓库连接正常"
                        )
                      }
                    >
                      测试连接
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        run(
                          () =>
                            sync.mutateAsync({ repositoryId: repository.id }),
                          "代码记录已同步"
                        )
                      }
                    >
                      <RefreshCw />
                      立即同步
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        run(
                          () =>
                            unbind.mutateAsync({ repositoryId: repository.id }),
                          "仓库同步已停用"
                        )
                      }
                    >
                      <Unplug />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {(unmatched.data ?? []).length > 0 && (
          <div className="border-t pt-4">
            <div className="mb-2 flex items-center justify-between">
              <strong className="text-sm">待关联代码记录</strong>
              <Badge variant="outline">{unmatched.data?.length ?? 0}条</Badge>
            </div>
            <div className="space-y-2">
              {unmatched.data?.slice(0, 10).map(event => (
                <div
                  key={event.id}
                  className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 text-sm">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">
                        {eventTypeLabel(event.eventType)}
                      </Badge>
                      <strong className="truncate">{event.title}</strong>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {event.author || "未知作者"} ·{" "}
                      {new Date(event.occurredAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {event.url && (
                      <Button size="icon" variant="ghost" asChild>
                        <a href={event.url} target="_blank" rel="noreferrer">
                          <ExternalLink className="h-4 w-4" />
                        </a>
                      </Button>
                    )}
                    {canManage && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setLinkingId(event.id);
                          setLinkForm({
                            targetType: "delivery_version",
                            targetId: "",
                          });
                        }}
                      >
                        关联到项目
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>

      <Sheet open={bindOpen} onOpenChange={setBindOpen}>
        <SheetContent className="w-full sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>绑定GitHub仓库</SheetTitle>
            <SheetDescription>
              仅使用服务器中的只读凭证，凭证不会返回浏览器。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4">
            <label className="block text-sm font-medium">
              仓库所有者
              <Input
                className="mt-1"
                value={repoForm.owner}
                onChange={event =>
                  setRepoForm(value => ({
                    ...value,
                    owner: event.target.value,
                  }))
                }
                placeholder="ARMYAMY"
              />
            </label>
            <label className="block text-sm font-medium">
              仓库名称
              <Input
                className="mt-1"
                value={repoForm.name}
                onChange={event =>
                  setRepoForm(value => ({ ...value, name: event.target.value }))
                }
                placeholder="fde_v2"
              />
            </label>
            <label className="block text-sm font-medium">
              默认分支
              <Input
                className="mt-1"
                value={repoForm.defaultBranch}
                onChange={event =>
                  setRepoForm(value => ({
                    ...value,
                    defaultBranch: event.target.value,
                  }))
                }
              />
            </label>
            <Button
              className="w-full"
              disabled={!repoForm.owner.trim() || !repoForm.name.trim()}
              onClick={async () => {
                const succeeded = await run(
                  () =>
                    bind.mutateAsync({
                      projectId,
                      expectedProjectVersion: projectVersion,
                      owner: repoForm.owner,
                      name: repoForm.name,
                      defaultBranch: repoForm.defaultBranch || undefined,
                    }),
                  "GitHub仓库已绑定"
                );
                if (succeeded) setBindOpen(false);
              }}
            >
              测试并绑定
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={!!currentEvent}
        onOpenChange={open => !open && setLinkingId(null)}
      >
        <SheetContent className="w-full sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>关联代码记录</SheetTitle>
            <SheetDescription>{currentEvent?.title}</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4">
            <label className="block text-sm font-medium">
              关联到
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={linkForm.targetType}
                onChange={event =>
                  setLinkForm({
                    targetType: event.target
                      .value as typeof linkForm.targetType,
                    targetId: "",
                  })
                }
              >
                <option value="delivery_version">交付版本</option>
                <option value="requirement">需求</option>
                <option value="task">项目任务</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              具体对象
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={linkForm.targetId}
                onChange={event =>
                  setLinkForm(value => ({
                    ...value,
                    targetId: event.target.value,
                  }))
                }
              >
                <option value="">请选择</option>
                {targetOptions.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <Button
              className="w-full"
              disabled={!currentEvent || !linkForm.targetId}
              onClick={async () => {
                if (!currentEvent) return;
                const succeeded = await run(
                  () =>
                    link.mutateAsync({
                      externalEventId: currentEvent.id,
                      targetType: linkForm.targetType,
                      targetId: Number(linkForm.targetId),
                      relationType:
                        linkForm.targetType === "delivery_version"
                          ? "delivers"
                          : "implements",
                    }),
                  "代码记录已关联"
                );
                if (succeeded) setLinkingId(null);
              }}
            >
              确认关联
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </Card>
  );
}

function eventTypeLabel(type: string) {
  return (
    {
      commit: "Commit",
      pull_request: "PR",
      release: "Release",
      tag: "Tag",
    }[type] ?? type
  );
}
