import { Pencil, Plus, Search, ShieldAlert, UserRound } from "lucide-react";
import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";

export function ProjectMemoryInsights({
  projectId,
  projectVersion,
  canEdit,
  canManage,
  memoryEnabled,
  aiEnabled,
  searchEnabled,
  members,
}: {
  projectId: number;
  projectVersion: number;
  canEdit: boolean;
  canManage: boolean;
  memoryEnabled: boolean;
  aiEnabled: boolean;
  searchEnabled: boolean;
  members: Array<{ userId: number; username: string; displayName: string | null }>;
}) {
  const [query, setQuery] = useState("");
  const utils = trpc.useUtils();
  const [error, setError] = useState("");
  const [riskOpen, setRiskOpen] = useState(false);
  const [stakeholderOpen, setStakeholderOpen] = useState(false);
  const [selectedRiskId, setSelectedRiskId] = useState<number | null>(null);
  const [selectedStakeholderId, setSelectedStakeholderId] = useState<
    number | null
  >(null);
  const [riskForm, setRiskForm] = useState({
    description: "",
    impact: "",
    likelihood: "medium",
    mitigation: "",
    ownerUserId: "",
  });
  const [stakeholderForm, setStakeholderForm] = useState({
    name: "",
    title: "",
    projectRole: "",
    concerns: "",
    influence: "medium",
    attitude: "neutral",
    lastInteractionAt: "",
  });
  const risks = trpc.projectRisk.list.useQuery(
    { projectId },
    { enabled: memoryEnabled, retry: false }
  );
  const stakeholders = trpc.projectStakeholder.list.useQuery(
    { projectId, includeArchived: false },
    { enabled: memoryEnabled, retry: false }
  );
  const inbox = trpc.projectMemory.aiReviewQueue.useQuery(
    { projectId, scope: "latest", limit: 1 },
    { enabled: aiEnabled && canManage, retry: false }
  );
  const search = trpc.projectMemory.search.useQuery(
    { projectId, query, limit: 10 },
    { enabled: searchEnabled && query.trim().length >= 2, retry: false }
  );
  const createRisk = trpc.projectRisk.create.useMutation();
  const updateRisk = trpc.projectRisk.update.useMutation();
  const createStakeholder = trpc.projectStakeholder.create.useMutation();
  const updateStakeholder = trpc.projectStakeholder.update.useMutation();
  const selectedRisk =
    risks.data?.find(item => item.id === selectedRiskId) ?? null;
  const selectedStakeholder =
    stakeholders.data?.find(item => item.id === selectedStakeholderId) ?? null;
  const refresh = async () => {
    await Promise.all([
      utils.projectRisk.list.invalidate({ projectId }),
      utils.projectStakeholder.list.invalidate({
        projectId,
        includeArchived: false,
      }),
      utils.project.getOverview.invalidate({ projectId }),
    ]);
  };
  const run = async (work: () => Promise<unknown>, done: () => void) => {
    setError("");
    try {
      await work();
      await refresh();
      done();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  };
  const openRisk = (item?: NonNullable<typeof risks.data>[number]) => {
    setSelectedRiskId(item?.id ?? null);
    setRiskForm(
      item
        ? {
            description: item.description,
            impact: item.impact ?? "",
            likelihood: item.likelihood,
            mitigation: item.mitigation ?? "",
            ownerUserId: item.ownerUserId ? String(item.ownerUserId) : "",
          }
        : {
            description: "",
            impact: "",
            likelihood: "medium",
            mitigation: "",
            ownerUserId: "",
          }
    );
    setRiskOpen(true);
  };
  const openStakeholder = (
    item?: NonNullable<typeof stakeholders.data>[number]
  ) => {
    setSelectedStakeholderId(item?.id ?? null);
    setStakeholderForm(
      item
        ? {
            name: item.name,
            title: item.title ?? "",
            projectRole: item.projectRole ?? "",
            concerns: item.concerns ?? "",
            influence: item.influence,
            attitude: item.attitude,
            lastInteractionAt: item.lastInteractionAt
              ? new Date(item.lastInteractionAt).toISOString().slice(0, 10)
              : "",
          }
        : {
            name: "",
            title: "",
            projectRole: "",
            concerns: "",
            influence: "medium",
            attitude: "neutral",
            lastInteractionAt: "",
          }
    );
    setStakeholderOpen(true);
  };
  if (!memoryEnabled && !aiEnabled && !searchEnabled) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">项目记忆概况</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        )}
        {memoryEnabled && (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg bg-red-50 p-3">
              <p className="text-xs text-red-600">未关闭风险</p>
              <p className="mt-1 text-xl font-bold text-red-800">
                {risks.data?.filter(item => item.status !== "closed").length ??
                  0}
              </p>
            </div>
            <div className="rounded-lg bg-blue-50 p-3">
              <p className="text-xs text-blue-600">项目关键人</p>
              <p className="mt-1 text-xl font-bold text-blue-800">
                {stakeholders.data?.length ?? 0}
              </p>
            </div>
            <div className="rounded-lg bg-violet-50 p-3">
              <p className="text-xs text-violet-600">本次待确认建议</p>
              <p className="mt-1 text-xl font-bold text-violet-800">
                {canManage ? (inbox.data?.total ?? 0) : "—"}
              </p>
            </div>
          </div>
        )}
        {memoryEnabled && (
          <section>
            <div className="flex items-center justify-between">
              <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
                <ShieldAlert className="h-3 w-3" />
                当前风险
              </p>
              {canEdit && (
                <Button size="sm" variant="ghost" onClick={() => openRisk()}>
                  <Plus className="h-4 w-4" />
                  新增
                </Button>
              )}
            </div>
            <div className="mt-2 space-y-2">
              {risks.data?.length ? (
                risks.data
                  .filter(item => item.status !== "closed")
                  .slice(0, 5)
                  .map(item => (
                    <button
                      key={item.id}
                      className="flex w-full items-center justify-between rounded-lg border border-slate-200 p-3 text-left text-sm hover:bg-slate-50"
                      onClick={() => openRisk(item)}
                    >
                      <span>
                        <strong>{item.code}</strong> ·{" "}
                        {item.description.slice(0, 60)}
                      </span>
                      {canEdit && (
                        <Pencil className="h-3.5 w-3.5 text-slate-400" />
                      )}
                    </button>
                  ))
              ) : (
                <p className="text-sm text-slate-400">暂无项目风险</p>
              )}
            </div>
          </section>
        )}
        {memoryEnabled && (
          <section>
            <div className="flex items-center justify-between">
              <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
                <UserRound className="h-3 w-3" />
                关键人
              </p>
              {canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => openStakeholder()}
                >
                  <Plus className="h-4 w-4" />
                  新增
                </Button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {stakeholders.data?.length ? (
                stakeholders.data.slice(0, 8).map(item => (
                  <button key={item.id} onClick={() => openStakeholder(item)}>
                    <Badge variant="secondary" className="cursor-pointer">
                      {item.name}
                      {item.projectRole ? ` · ${item.projectRole}` : ""}
                    </Badge>
                  </button>
                ))
              ) : (
                <p className="text-sm text-slate-400">暂无项目关键人</p>
              )}
            </div>
          </section>
        )}
        {searchEnabled && (
          <section className="border-t pt-4">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                className="pl-9"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="搜索项目需求、决策、任务、风险和资料"
              />
            </div>
            {query.trim().length >= 2 && (
              <div className="mt-3 space-y-2">
                {search.data?.length ? (
                  search.data.map(item => (
                    <div key={item.id} className="rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium">{item.title}</p>
                        <Badge variant="secondary">{item.sourceType}</Badge>
                      </div>
                      <p className="mt-1 line-clamp-3 text-xs text-slate-500">
                        {item.excerpt}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-slate-400">
                    没有找到相关项目内容。
                  </p>
                )}
              </div>
            )}
          </section>
        )}
      </CardContent>
      <Sheet open={riskOpen} onOpenChange={setRiskOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {!canEdit ? "查看项目风险" : selectedRisk ? "编辑项目风险" : "新增项目风险"}
            </SheetTitle>
            <SheetDescription>
              记录风险、影响和应对方式；AI确认写入的风险也可以继续人工维护。
            </SheetDescription>
          </SheetHeader>
          <fieldset disabled={!canEdit} className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              风险描述
              <Textarea
                className="mt-1"
                value={riskForm.description}
                onChange={event =>
                  setRiskForm(v => ({ ...v, description: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              可能影响
              <Textarea
                className="mt-1"
                value={riskForm.impact}
                onChange={event =>
                  setRiskForm(v => ({ ...v, impact: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              发生可能性
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={riskForm.likelihood}
                onChange={event =>
                  setRiskForm(v => ({ ...v, likelihood: event.target.value }))
                }
              >
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              风险负责人
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={riskForm.ownerUserId}
                disabled={!canManage}
                onChange={event => setRiskForm(v => ({ ...v, ownerUserId: event.target.value }))}
              >
                <option value="">待分配</option>
                {members.map(member => <option key={member.userId} value={member.userId}>{member.displayName || member.username}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium">
              应对方式
              <Textarea
                className="mt-1"
                value={riskForm.mitigation}
                onChange={event =>
                  setRiskForm(v => ({ ...v, mitigation: event.target.value }))
                }
              />
            </label>
            {canEdit && <Button
              className="w-full"
              disabled={!riskForm.description.trim()}
              onClick={() =>
                run(
                  () =>
                    selectedRisk
                      ? updateRisk.mutateAsync({
                          riskId: selectedRisk.id,
                          expectedVersion: selectedRisk.version,
                          description: riskForm.description,
                          impact: riskForm.impact || null,
                          likelihood: riskForm.likelihood as
                            "high" | "medium" | "low",
                          mitigation: riskForm.mitigation || null,
                          ...(canManage ? { ownerUserId: riskForm.ownerUserId ? Number(riskForm.ownerUserId) : null } : {}),
                        })
                      : createRisk.mutateAsync({
                          projectId,
                          expectedProjectVersion: projectVersion,
                          description: riskForm.description,
                          impact: riskForm.impact || null,
                          likelihood: riskForm.likelihood as
                            "high" | "medium" | "low",
                          mitigation: riskForm.mitigation || null,
                          ownerUserId: canManage && riskForm.ownerUserId ? Number(riskForm.ownerUserId) : null,
                        }),
                  () => setRiskOpen(false)
                )
              }
            >
              {selectedRisk ? "保存风险" : "创建风险"}
            </Button>}
          </fieldset>
        </SheetContent>
      </Sheet>
      <Sheet open={stakeholderOpen} onOpenChange={setStakeholderOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {!canEdit ? "查看项目关键人" : selectedStakeholder ? "编辑项目关键人" : "新增项目关键人"}
            </SheetTitle>
            <SheetDescription>
              记录客户侧角色、关注点和影响力。
            </SheetDescription>
          </SheetHeader>
          <fieldset disabled={!canEdit} className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              姓名
              <Input
                className="mt-1"
                value={stakeholderForm.name}
                onChange={event =>
                  setStakeholderForm(v => ({ ...v, name: event.target.value }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                职位
                <Input
                  className="mt-1"
                  value={stakeholderForm.title}
                  onChange={event =>
                    setStakeholderForm(v => ({
                      ...v,
                      title: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="text-sm font-medium">
                项目角色
                <Input
                  className="mt-1"
                  value={stakeholderForm.projectRole}
                  onChange={event =>
                    setStakeholderForm(v => ({
                      ...v,
                      projectRole: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
            <label className="block text-sm font-medium">
              关注点
              <Textarea
                className="mt-1"
                value={stakeholderForm.concerns}
                onChange={event =>
                  setStakeholderForm(v => ({
                    ...v,
                    concerns: event.target.value,
                  }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                影响力
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={stakeholderForm.influence}
                  onChange={event =>
                    setStakeholderForm(v => ({
                      ...v,
                      influence: event.target.value,
                    }))
                  }
                >
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </select>
              </label>
              <label className="text-sm font-medium">
                态度
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={stakeholderForm.attitude}
                  onChange={event =>
                    setStakeholderForm(v => ({
                      ...v,
                      attitude: event.target.value,
                    }))
                  }
                >
                  <option value="supportive">支持</option>
                  <option value="neutral">中立</option>
                  <option value="opposed">反对</option>
                  <option value="unknown">未知</option>
                </select>
              </label>
            </div>
            <label className="block text-sm font-medium">
              最近互动日期
              <Input
                type="date"
                className="mt-1"
                value={stakeholderForm.lastInteractionAt}
                onChange={event =>
                  setStakeholderForm(v => ({
                    ...v,
                    lastInteractionAt: event.target.value,
                  }))
                }
              />
            </label>
            {canEdit && <Button
              className="w-full"
              disabled={!stakeholderForm.name.trim()}
              onClick={() =>
                run(
                  () =>
                    selectedStakeholder
                      ? updateStakeholder.mutateAsync({
                          stakeholderId: selectedStakeholder.id,
                          expectedVersion: selectedStakeholder.version,
                          name: stakeholderForm.name,
                          title: stakeholderForm.title || null,
                          projectRole: stakeholderForm.projectRole || null,
                          concerns: stakeholderForm.concerns || null,
                          influence: stakeholderForm.influence as
                            "high" | "medium" | "low",
                          attitude: stakeholderForm.attitude as
                            "supportive" | "neutral" | "opposed" | "unknown",
                          lastInteractionAt: stakeholderForm.lastInteractionAt
                            ? new Date(
                                `${stakeholderForm.lastInteractionAt}T00:00:00`
                              )
                            : null,
                        })
                      : createStakeholder.mutateAsync({
                          projectId,
                          expectedProjectVersion: projectVersion,
                          name: stakeholderForm.name,
                          title: stakeholderForm.title || null,
                          projectRole: stakeholderForm.projectRole || null,
                          concerns: stakeholderForm.concerns || null,
                          influence: stakeholderForm.influence as
                            "high" | "medium" | "low",
                          attitude: stakeholderForm.attitude as
                            "supportive" | "neutral" | "opposed" | "unknown",
                          lastInteractionAt: stakeholderForm.lastInteractionAt
                            ? new Date(
                                `${stakeholderForm.lastInteractionAt}T00:00:00`
                              )
                            : null,
                        }),
                  () => setStakeholderOpen(false)
                )
              }
            >
              {selectedStakeholder ? "保存关键人" : "创建关键人"}
            </Button>}
          </fieldset>
        </SheetContent>
      </Sheet>
    </Card>
  );
}
