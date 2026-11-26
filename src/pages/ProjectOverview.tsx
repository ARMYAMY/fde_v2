import type { z } from "zod";
import type { ProjectUpdateSchema } from "@contracts/project";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  ArrowLeft,
  Archive,
  BriefcaseBusiness,
  Bot,
  CheckCircle2,
  ClipboardList,
  Clock3,
  FileArchive,
  FilePlus2,
  Gavel,
  ListTree,
  Loader2,
  PauseCircle,
  PackageCheck,
  Pencil,
  ShieldAlert,
  UserPlus,
  UserRoundCheck,
  Users,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/common/AppConfirm";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import {
  ProjectTabsBar,
  type ProjectTabItem,
} from "@/components/project/ProjectTabsBar";
import { ProjectMemoryPanel } from "@/components/project/ProjectMemoryPanel";
import { ProjectPlanPanel } from "@/components/project/ProjectPlanPanel";
import { ProjectRequirementsTable } from "@/components/project/ProjectRequirementsTable";
import { ProjectAiInbox } from "@/components/project/ProjectAiInbox";
import { ProjectAiSummary } from "@/components/project/ProjectAiSummary";
import { ProjectMemoryInsights } from "@/components/project/ProjectMemoryInsights";
import { ProjectDeliveryPanel } from "@/components/project/ProjectDeliveryPanel";
import {
  ProjectAiOrganizerHero,
  ProjectAiUploadDialog,
} from "@/components/project/ProjectAiOrganizerLauncher";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

const statusText: Record<string, string> = {
  active: "进行中",
  on_hold: "暂停",
  completed: "已完成",
  archived: "已归档",
};

const roleText: Record<string, string> = {
  owner: "负责人",
  sales: "销售",
  fde: "FDE",
  developer: "开发",
  reviewer: "审核人",
  observer: "观察者",
};

const riskText: Record<string, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
};

const changeTypeText: Record<string, string> = {
  created: "创建项目",
  stage_changed: "阶段变更",
  status_changed: "状态变更",
  access_level_changed: "访问级别变更",
  archived: "归档",
  converted_to_project: "商机转项目",
  updated: "信息更新",
};

export default function ProjectOverview() {
  const params = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const projectId = Number(params.projectId);
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aiUploadOpen, setAiUploadOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [edit, setEdit] = useState({
    name: "",
    background: "",
    objective: "",
    scope: "",
    currentSituation: "",
    accessLevel: "internal",
    riskLevel: "low",
  });
  const [editBase, setEditBase] = useState<{ values: typeof edit; version: number } | null>(null);
  const [newMember, setNewMember] = useState({
    userId: "",
    role: "fde" as "sales" | "fde" | "developer" | "reviewer" | "observer",
  });

  const overview = trpc.project.getOverview.useQuery(
    { projectId },
    { enabled: Number.isInteger(projectId) && projectId > 0, retry: false }
  );
  const availableMembers = trpc.project.availableMembers.useQuery(undefined, {
    retry: false,
  });
  const featureFlags = trpc.project.featureFlags.useQuery(undefined, {
    retry: false,
  });
  const deliveryOverview = trpc.delivery.listVersions.useQuery(
    { projectId },
    {
      enabled:
        Number.isInteger(projectId) &&
        projectId > 0 &&
        featureFlags.data?.projectDelivery === true,
      retry: false,
    }
  );
  const data = overview.data;

  const refresh = async () => {
    await Promise.all([
      utils.project.get.invalidate({ projectId }),
      utils.project.getOverview.invalidate({ projectId }),
      utils.project.list.invalidate(),
      utils.delivery.listVersions.invalidate({ projectId }),
      utils.projectPlan.list.invalidate({ projectId }),
      utils.projectPlan.myTasks.invalidate(),
      utils.requirement.list.invalidate({ projectId }),
    ]);
  };
  const onSuccess = async (text: string) => {
    await refresh();
    setMessage(text);
    setTimeout(() => setMessage(""), 3000);
  };

  const updateProject = trpc.project.update.useMutation({
    onSuccess: async () => {
      setSettingsOpen(false);
      await onSuccess("项目资料已更新");
    },
  });
  const convertProject = trpc.project.convertToProject.useMutation({
    onSuccess: () => onSuccess("商机已转换为项目，历史记录保持不变"),
  });
  const changeStatus = trpc.project.changeStatus.useMutation({
    onSuccess: () => onSuccess("项目状态已更新"),
  });
  const archiveProject = trpc.project.archive.useMutation({
    onSuccess: () => onSuccess("项目已归档"),
  });
  const addMember = trpc.project.addMember.useMutation({
    onSuccess: () => {
      setNewMember({ userId: "", role: "fde" });
      return onSuccess("成员已加入项目");
    },
  });
  const updateMember = trpc.project.updateMember.useMutation({
    onSuccess: () => onSuccess("成员角色已更新"),
  });
  const removeMember = trpc.project.removeMember.useMutation({
    onSuccess: () => onSuccess("成员已移出项目"),
  });

  const existingUserIds = useMemo(
    () => new Set(data?.members.map(member => member.userId) ?? []),
    [data?.members]
  );
  const selectableMembers = (availableMembers.data ?? []).filter(
    member => !existingUserIds.has(member.id)
  );
  const mutationError =
    updateProject.error ||
    convertProject.error ||
    changeStatus.error ||
    archiveProject.error ||
    addMember.error ||
    updateMember.error ||
    removeMember.error;
  const busy =
    updateProject.isPending ||
    convertProject.isPending ||
    changeStatus.isPending ||
    archiveProject.isPending ||
    addMember.isPending ||
    updateMember.isPending ||
    removeMember.isPending;
  const requestedTab = searchParams.get("tab");
  const normalizedTab =
    requestedTab === "facts" ? "requirements" : requestedTab;
  const activeTab = [
    "overview",
    "plan",
    "timeline",
    "requirements",
    "decisions",
    "sources",
    "delivery",
    "ai-inbox",
  ].includes(normalizedTab ?? "")
    ? normalizedTab!
    : "overview";
  const focusType = searchParams.get("type");
  const focusId = Number(searchParams.get("id")) || null;
  const focusRequirementId = Number(searchParams.get("requirement")) || null;

  if (overview.isLoading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-7 w-7 animate-spin text-red-600" />
      </div>
    );
  }
  if (!data) {
    return (
      <Card className="mx-auto mt-16 max-w-lg">
        <CardContent className="p-8 text-center">
          <p className="text-zinc-700">
            {overview.error?.message ?? "项目不存在或无权访问"}
          </p>
          <Button
            className="mt-4"
            variant="outline"
            onClick={() => navigate("/projects")}
          >
            返回项目列表
          </Button>
        </CardContent>
      </Card>
    );
  }

  const { project, counts, abilities } = data;
  const projectTabs: ProjectTabItem[] = [
    { value: "overview", label: "概览" },
    ...(featureFlags.data?.projectPlan
      ? [{ value: "plan", label: "项目计划", icon: ListTree }]
      : []),
    ...(featureFlags.data?.projectMemoryWrite
      ? [
          { value: "timeline", label: "项目进展", icon: Clock3 },
          { value: "requirements", label: "需求", icon: ClipboardList },
          { value: "decisions", label: "决策", icon: Gavel },
          { value: "sources", label: "会议与资料", icon: FileArchive },
        ]
      : []),
    ...(featureFlags.data?.projectDelivery
      ? [{ value: "delivery", label: "交付", icon: PackageCheck }]
      : []),
    ...(featureFlags.data?.projectMemoryAiAvailable && abilities.canEdit
      ? [
          {
            value: "ai-inbox",
            label:
              counts.pendingAiCandidates > 0
                ? `AI整理 (${counts.pendingAiCandidates})`
                : "AI整理",
            icon: Bot,
            accent: "violet" as const,
          },
        ]
      : []),
  ];
  const projectChanges = () => {
    if (!editBase) return {};
    const original = editBase.values;
    const changes: Omit<z.infer<typeof ProjectUpdateSchema>, "projectId" | "expectedVersion"> = {};
    if (edit.name.trim() !== original.name) changes.name = edit.name.trim();
    for (const field of ["background", "objective", "scope", "currentSituation"] as const) {
      if (edit[field] !== original[field]) changes[field] = edit[field].trim() || null;
    }
    if (edit.riskLevel !== original.riskLevel) changes.riskLevel = edit.riskLevel as "low" | "medium" | "high";
    if (abilities.canManage && edit.accessLevel !== original.accessLevel) {
      changes.accessLevel = edit.accessLevel as "internal" | "restricted" | "confidential";
    }
    return changes;
  };
  const changes = projectChanges();
  const ownerLabel = data.ownerName ? `项目负责人（${data.ownerName}）` : "项目负责人";
  const openSettings = () => {
    const values = {
      name: project.name,
      background: project.background ?? "",
      objective: project.objective ?? "",
      scope: project.scope ?? "",
      currentSituation: project.currentSituation ?? "",
      accessLevel: project.accessLevel,
      riskLevel: project.riskLevel,
    };
    setEdit(values);
    setEditBase({ values, version: project.version });
    updateProject.reset();
    setSettingsOpen(true);
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link
            to="/projects"
            className="mb-2 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-900"
          >
            <ArrowLeft className="h-4 w-4" />
            项目列表
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-zinc-900">
              {project.name}
            </h1>
            <span className="rounded-full bg-red-50 px-2 py-1 text-xs text-red-700">
              {project.businessType === "project" ? "项目" : "商机"}
            </span>
            <span className="rounded-full bg-zinc-100 px-2 py-1 text-xs text-zinc-700">
              {statusText[project.status] ?? project.status}
            </span>
          </div>
          <p className="mt-1 text-sm text-zinc-500">
            {project.code} · {data.customerName} · 负责人 {data.ownerName}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span
              className="rounded-full border px-2.5 py-1 font-medium"
              style={{
                borderColor: data.stageColor ?? "#cbd5e1",
                color: data.stageColor ?? "#475569",
                backgroundColor: data.stageColor
                  ? `${data.stageColor}12`
                  : "#f8fafc",
              }}
            >
              当前阶段：{data.stageName ?? "未设置"}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 font-medium ${
                project.riskLevel === "high"
                  ? "bg-red-50 text-red-700"
                  : project.riskLevel === "medium"
                    ? "bg-amber-50 text-amber-700"
                    : "bg-emerald-50 text-emerald-700"
              }`}
            >
              {riskText[project.riskLevel] ?? project.riskLevel}
            </span>
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-zinc-600">
              最后更新：
              {project.updatedAt
                ? new Date(project.updatedAt).toLocaleString("zh-CN", {
                    month: "numeric",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "暂无"}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={() =>
              navigate(`/quotes/builder?projectId=${project.id}`)
            }
          >
            <FilePlus2 />
            新建报价
          </Button>
          {abilities.canEdit && (
            <Button variant="outline" onClick={openSettings}>
              <Pencil />
              编辑项目
            </Button>
          )}
        </div>
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">
          {message}
        </div>
      )}
      {mutationError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {mutationError.message}
        </div>
      )}

      <Tabs
        value={activeTab}
        onValueChange={tab => {
          const next = new URLSearchParams(searchParams);
          if (tab === "overview") next.delete("tab");
          else next.set("tab", tab);
          next.delete("type");
          next.delete("id");
          setSearchParams(next);
        }}
        className="gap-4"
      >
        <ProjectTabsBar items={projectTabs} />
        <TabsContent value="overview" className="mt-4 space-y-4">
          <ProjectAiOrganizerHero
            canUpload={abilities.canEdit}
            enabled={featureFlags.data?.projectAiOrganizerAvailable === true}
            onUpload={() => setAiUploadOpen(true)}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              title="项目任务"
              value={counts.projectTasks.total}
              detail={`${Math.max(0, counts.projectTasks.total - counts.projectTasks.open)}项已完成`}
              icon={ListTree}
              tone="blue"
            />
            <Metric
              title="待分配"
              value={counts.projectTasks.unassigned}
              detail="需求负责人和任务执行人分开"
              icon={UserRoundCheck}
              tone="amber"
            />
            <Metric
              title="进行中任务"
              value={counts.projectTasks.inProgress}
              detail={`${counts.projectTasks.blocked}项阻塞`}
              icon={Clock3}
              tone="green"
            />
            <Metric
              title="开放风险"
              value={counts.openRisks}
              detail={`项目风险等级：${riskText[project.riskLevel] ?? project.riskLevel}`}
              icon={ShieldAlert}
              tone="red"
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">项目概览</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <OverviewSection
                    label="项目背景"
                    value={project.background}
                  />
                  <OverviewSection label="项目目标" value={project.objective} />
                  <OverviewSection label="项目范围" value={project.scope} />
                  <OverviewSection
                    label="当前情况"
                    value={project.currentSituation}
                  />
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">当前项目记忆状态</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm text-zinc-600">
                  <p>当前修订号：{project.memoryRevision}</p>
                  <p>
                    摘要状态：
                    {project.summaryStatus === "stale"
                      ? "需要重新生成"
                      : project.summaryStatus}
                  </p>
                  <p className="rounded-lg bg-red-50 p-3 text-red-700">
                    AI只会生成待确认建议；未经负责人确认，不会修改需求、决策、任务或项目状态。
                  </p>
                </CardContent>
              </Card>
              <ProjectAiSummary
                projectId={projectId}
                canManage={abilities.canManage}
                enabled={featureFlags.data?.projectMemoryAiAvailable === true}
              />
              <ProjectMemoryInsights
                projectId={projectId}
                projectVersion={project.version}
                canEdit={abilities.canEdit}
                canManage={abilities.canManage}
                memoryEnabled={featureFlags.data?.projectMemoryWrite === true}
                aiEnabled={featureFlags.data?.projectMemoryAiAvailable === true}
                searchEnabled={featureFlags.data?.projectMemorySearch === true}
              />
              {featureFlags.data?.projectDelivery && (
                <Card className="rounded-2xl border-red-100 shadow-sm">
                  <CardHeader className="flex-row items-center justify-between space-y-0">
                    <div>
                      <CardTitle className="text-base">最新交付</CardTitle>
                      <p className="mt-1 text-xs text-zinc-500">
                        需求、交付物、测试、部署和客户验收围绕版本统一管理。
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-600"
                      onClick={() => {
                        const next = new URLSearchParams(searchParams);
                        next.set("tab", "delivery");
                        setSearchParams(next);
                      }}
                    >
                      查看交付
                    </Button>
                  </CardHeader>
                  <CardContent>
                    {deliveryOverview.data?.[0] ? (
                      <div className="flex flex-wrap items-center gap-4 rounded-xl bg-zinc-950 p-4 text-white">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-zinc-400">
                            {deliveryOverview.data[0].versionNo}
                          </p>
                          <p className="mt-1 truncate font-bold">
                            {deliveryOverview.data[0].name}
                          </p>
                        </div>
                        <span className="rounded-full bg-white/10 px-3 py-1 text-xs">
                          {deliveryOverview.data[0].status === "accepted"
                            ? "客户已验收"
                            : deliveryOverview.data[0].status === "released"
                              ? "已发布"
                              : deliveryOverview.data[0].status === "testing"
                                ? "测试中"
                                : "草稿"}
                        </span>
                        <div className="text-right text-xs text-zinc-300">
                          {deliveryOverview.data[0].tests?.reduce(
                            (sum, item) => sum + item.passedCount,
                            0
                          ) ?? 0}
                          项测试通过
                          <br />
                          {deliveryOverview.data[0].requirementLinks?.length ??
                            0}
                          项需求已关联
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-dashed border-zinc-200 p-5 text-center text-sm text-zinc-500">
                        暂无交付版本。可以在“交付”中创建，也可以让AI根据交付说明生成草稿。
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">最近状态变化</CardTitle>
                </CardHeader>
                <CardContent>
                  {data.history.length === 0 ? (
                    <p className="text-sm text-zinc-500">暂无状态变化</p>
                  ) : (
                    <div className="space-y-3">
                      {data.history.slice(0, 12).map(item => (
                        <div
                          key={item.id}
                          className="border-l-2 border-zinc-200 pl-3"
                        >
                          <p className="text-sm font-medium text-zinc-800">
                            {changeTypeText[item.changeType] ?? item.changeType}
                          </p>
                          <p className="text-xs text-zinc-500">
                            {item.reason || "系统记录"} ·{" "}
                            {item.createdAt
                              ? new Date(item.createdAt).toLocaleString("zh-CN")
                              : ""}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
            <div className="space-y-4">
              <Card className="h-fit rounded-2xl shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Users className="h-4 w-4" />
                    项目成员
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {data.members.map(member => (
                    <div
                      key={member.id}
                      className="flex items-center justify-between rounded-lg bg-zinc-50 p-3"
                    >
                      <div>
                        <p className="text-sm font-medium text-zinc-800">
                          {member.displayName || member.username}
                        </p>
                        <p className="text-xs text-zinc-500">
                          {member.userId === project.ownerUserId
                            ? "负责人 · "
                            : ""}
                          {roleText[member.role] ?? member.role}
                        </p>
                      </div>
                      {member.canViewConfidential === 1 && (
                        <span className="text-[10px] text-purple-600">
                          可看机密
                        </span>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
              <Card className="rounded-2xl shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <ShieldAlert className="h-4 w-4" />
                    需要关注
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {counts.projectTasks.unassigned > 0 && (
                    <AttentionItem
                      title={`${counts.projectTasks.unassigned}项任务待分配`}
                      detail="由项目负责人或管理员安排执行人"
                      action="去项目计划"
                      onClick={() => {
                        const next = new URLSearchParams(searchParams);
                        next.set("tab", "plan");
                        setSearchParams(next);
                      }}
                    />
                  )}
                  {counts.pendingAiCandidates > 0 && (
                    <AttentionItem
                      title={`${counts.pendingAiCandidates}条AI建议待审核`}
                      detail="确认后才会写入正式项目数据"
                      action="去AI整理"
                      tone="violet"
                      onClick={() => {
                        const next = new URLSearchParams(searchParams);
                        next.set("tab", "ai-inbox");
                        setSearchParams(next);
                      }}
                    />
                  )}
                  {!counts.projectTasks.unassigned &&
                    !counts.pendingAiCandidates && (
                      <p className="text-sm text-zinc-500">
                        当前没有需要立即处理的事项。
                      </p>
                    )}
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>
        {featureFlags.data?.projectPlan && (
          <TabsContent value="plan" className="mt-4">
            <ProjectPlanPanel
              projectId={projectId}
              projectVersion={project.version}
              canEdit={abilities.canEdit}
              canManage={abilities.canManage}
              focusRequirementId={focusRequirementId}
              onChanged={refresh}
            />
          </TabsContent>
        )}
        {featureFlags.data?.projectMemoryWrite && (
          <TabsContent value="timeline" className="mt-4">
            <ProjectMemoryPanel
              ownerLabel={ownerLabel}
              projectId={projectId}
              projectVersion={project.version}
              memoryRevision={project.memoryRevision}
              canEdit={abilities.canEdit}
              canManage={abilities.canManage}
              mode="timeline"
              focusId={focusType === "progress" ? focusId : null}
              timelineDigestEnabled={featureFlags.data?.projectTimelineDigest}
              onChanged={refresh}
            />
          </TabsContent>
        )}
        {featureFlags.data?.projectMemoryWrite && (
          <TabsContent value="requirements" className="mt-4">
            <ProjectRequirementsTable
              projectId={projectId}
              projectVersion={project.version}
              canEdit={abilities.canEdit}
              canManage={abilities.canManage}
              projectPlanEnabled={!!featureFlags.data?.projectPlan}
              members={data.members}
              focusId={focusType === "requirement" ? focusId : null}
              onChanged={refresh}
            />
          </TabsContent>
        )}
        {featureFlags.data?.projectMemoryWrite && (
          <TabsContent value="decisions" className="mt-4">
            <ProjectMemoryPanel
              ownerLabel={ownerLabel}
              projectId={projectId}
              projectVersion={project.version}
              memoryRevision={project.memoryRevision}
              canEdit={abilities.canEdit}
              canManage={abilities.canManage}
              mode="facts"
              focusType="decision"
              focusId={focusType === "decision" ? focusId : null}
              onChanged={refresh}
            />
          </TabsContent>
        )}
        {featureFlags.data?.projectMemoryWrite && (
          <TabsContent value="sources" className="mt-4 space-y-4">
            <ProjectAiOrganizerHero
              compact
              canUpload={abilities.canEdit}
              enabled={featureFlags.data?.projectAiOrganizerAvailable === true}
              onUpload={() => setAiUploadOpen(true)}
            />
            <ProjectMemoryPanel
              ownerLabel={ownerLabel}
              projectId={projectId}
              projectVersion={project.version}
              memoryRevision={project.memoryRevision}
              canEdit={abilities.canEdit}
              canManage={abilities.canManage}
              mode="sources"
              focusType={focusType}
              focusId={focusId}
              onChanged={refresh}
            />
          </TabsContent>
        )}
        {featureFlags.data?.projectDelivery && (
          <TabsContent value="delivery" className="mt-4">
            <ProjectDeliveryPanel
              projectId={projectId}
              projectVersion={project.version}
              canEdit={abilities.canEdit}
              canManage={abilities.canManage}
              members={data.members}
              githubEnabled={featureFlags.data?.projectGithubSync === true}
              onChanged={refresh}
            />
          </TabsContent>
        )}
        {featureFlags.data?.projectMemoryAiAvailable && abilities.canEdit && (
          <TabsContent value="ai-inbox" className="mt-4">
            <ProjectAiInbox
              ownerLabel={ownerLabel}
              projectId={projectId}
              memoryRevision={project.memoryRevision}
              organizerEnabled={
                featureFlags.data?.projectAiOrganizerAvailable === true
              }
              canManage={abilities.canManage}
              members={data.members}
              onUpload={() => setAiUploadOpen(true)}
              onChanged={refresh}
            />
          </TabsContent>
        )}
      </Tabs>

      <ProjectAiUploadDialog
        ownerLabel={ownerLabel}
        canManage={abilities.canManage}
        open={aiUploadOpen}
        onOpenChange={setAiUploadOpen}
        projectId={projectId}
        projectVersion={project.version}
        memoryRevision={project.memoryRevision}
        onChanged={refresh}
        onReview={() => {
          setAiUploadOpen(false);
          const next = new URLSearchParams(searchParams);
          next.set("tab", "ai-inbox");
          setSearchParams(next);
        }}
      />

      <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>项目设置</SheetTitle>
            <SheetDescription>
              关键更新使用版本校验，发生冲突时你的输入会保留。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-6 px-4 pb-8">
            <section className="space-y-3">
              <h3 className="text-sm font-semibold">基础信息</h3>
              <label className="block text-sm">
                名称
                <Input
                  className="mt-1"
                  value={edit.name}
                  onChange={event =>
                    setEdit(current => ({
                      ...current,
                      name: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="block text-sm">
                项目背景
                <textarea
                  rows={3}
                  value={edit.background}
                  onChange={event =>
                    setEdit(current => ({
                      ...current,
                      background: event.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-md border p-3 text-sm"
                />
              </label>
              <label className="block text-sm">
                目标
                <textarea
                  rows={4}
                  value={edit.objective}
                  onChange={event =>
                    setEdit(current => ({
                      ...current,
                      objective: event.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-md border p-3 text-sm"
                />
              </label>
              <label className="block text-sm">
                项目范围
                <textarea
                  rows={3}
                  value={edit.scope}
                  onChange={event =>
                    setEdit(current => ({
                      ...current,
                      scope: event.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-md border p-3 text-sm"
                />
              </label>
              <label className="block text-sm">
                当前情况
                <textarea
                  rows={3}
                  value={edit.currentSituation}
                  onChange={event =>
                    setEdit(current => ({
                      ...current,
                      currentSituation: event.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-md border p-3 text-sm"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm">
                  风险
                  <select
                    value={edit.riskLevel}
                    onChange={event =>
                      setEdit(current => ({
                        ...current,
                        riskLevel: event.target.value,
                      }))
                    }
                    className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  >
                    <option value="low">低</option>
                    <option value="medium">中</option>
                    <option value="high">高</option>
                  </select>
                </label>
                <label className="block text-sm">
                  可见范围
                  <select
                    value={edit.accessLevel}
                    disabled={!abilities.canManage}
                    onChange={event =>
                      setEdit(current => ({
                        ...current,
                        accessLevel: event.target.value,
                      }))
                    }
                    className="mt-1 h-10 w-full rounded-md border bg-white px-3 disabled:bg-zinc-50"
                  >
                    <option value="internal">内部可见</option>
                    <option value="restricted">仅成员</option>
                    <option value="confidential">机密</option>
                  </select>
                </label>
              </div>
              <Button
                disabled={busy || !edit.name.trim() || !Object.keys(changes).length}
                onClick={() => {
                  if (editBase) updateProject.mutate({ projectId, expectedVersion: editBase.version, ...changes });
                }}
              >
                保存基础信息
              </Button>
              {updateProject.error && (
                <p role="alert" className="text-sm text-red-600">{updateProject.error.message}</p>
              )}
            </section>

            {abilities.canManage && (
              <section className="space-y-3 border-t pt-5">
                <h3 className="text-sm font-semibold">成员管理</h3>
                <div className="flex gap-2">
                  <select
                    value={newMember.userId}
                    onChange={event =>
                      setNewMember(current => ({
                        ...current,
                        userId: event.target.value,
                      }))
                    }
                    className="h-10 min-w-0 flex-1 rounded-md border bg-white px-3 text-sm"
                  >
                    <option value="">选择成员</option>
                    {selectableMembers.map(member => (
                      <option key={member.id} value={member.id}>
                        {member.displayName || member.username}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newMember.role}
                    onChange={event =>
                      setNewMember(current => ({
                        ...current,
                        role: event.target.value as typeof current.role,
                      }))
                    }
                    className="h-10 rounded-md border bg-white px-2 text-sm"
                  >
                    {Object.entries(roleText)
                      .filter(([role]) => role !== "owner")
                      .map(([role, text]) => (
                        <option key={role} value={role}>
                          {text}
                        </option>
                      ))}
                  </select>
                  <Button
                    size="icon"
                    disabled={!newMember.userId || busy}
                    onClick={() =>
                      addMember.mutate({
                        projectId,
                        userId: Number(newMember.userId),
                        role: newMember.role,
                        canViewConfidential: false,
                        expectedProjectVersion: project.version,
                      })
                    }
                  >
                    <UserPlus />
                  </Button>
                </div>
                <div className="space-y-2">
                  {data.members.map(member => (
                    <div
                      key={member.id}
                      className="flex items-center gap-2 rounded-lg border p-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {member.displayName || member.username}
                        {member.userId === project.ownerUserId
                          ? "（负责人）"
                          : ""}
                      </span>
                      <select
                        value={member.role === "owner" ? "fde" : member.role}
                        disabled={busy || member.role === "owner"}
                        onChange={event =>
                          updateMember.mutate({
                            projectId,
                            memberId: member.id,
                            role: event.target.value as
                              | "sales"
                              | "fde"
                              | "developer"
                              | "reviewer"
                              | "observer",
                            canViewConfidential:
                              member.canViewConfidential === 1,
                            expectedProjectVersion: project.version,
                          })
                        }
                        className="h-8 rounded border bg-white px-2 text-xs disabled:bg-zinc-50"
                      >
                        {Object.entries(roleText)
                          .filter(([role]) => role !== "owner")
                          .map(([role, text]) => (
                            <option key={role} value={role}>
                              {text}
                            </option>
                          ))}
                      </select>
                      {member.userId !== project.ownerUserId &&
                        member.role !== "owner" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={async () => {
                              const confirmed = await confirmDialog({
                                title: "移出该成员？",
                                description: "移出后该成员不再参与本项目，其历史记录仍保留。",
                                confirmLabel: "确认移出",
                                tone: "danger",
                              });
                              if (confirmed) {
                                removeMember.mutate({
                                  projectId,
                                  memberId: member.id,
                                  expectedProjectVersion: project.version,
                                });
                              }
                            }}
                          >
                            移出
                          </Button>
                        )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {abilities.canManage && (
              <section className="space-y-3 border-t pt-5">
                <h3 className="text-sm font-semibold">状态操作</h3>
                <div className="flex flex-wrap gap-2">
                  {project.businessType === "opportunity" && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={async () => {
                        const confirmed = await confirmDialog({
                          title: "转为正式项目？",
                          description: "历史记录将保留。",
                          confirmLabel: "确认转为项目",
                        });
                        if (confirmed) {
                          convertProject.mutate({
                            projectId,
                            expectedVersion: project.version,
                            reason: "负责人确认商机转项目",
                          });
                        }
                      }}
                    >
                      <BriefcaseBusiness />
                      转为项目
                    </Button>
                  )}
                  {project.status === "active" ? (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        changeStatus.mutate({
                          projectId,
                          status: "on_hold",
                          expectedVersion: project.version,
                          reason: "负责人暂停项目",
                        })
                      }
                    >
                      <PauseCircle />
                      暂停
                    </Button>
                  ) : project.status === "on_hold" ? (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        changeStatus.mutate({
                          projectId,
                          status: "active",
                          expectedVersion: project.version,
                          reason: "负责人恢复项目",
                        })
                      }
                    >
                      恢复进行
                    </Button>
                  ) : null}
                  {project.status !== "completed" &&
                    project.status !== "archived" && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          changeStatus.mutate({
                            projectId,
                            status: "completed",
                            expectedVersion: project.version,
                            reason: "负责人确认完成",
                          })
                        }
                      >
                        <CheckCircle2 />
                        标记完成
                      </Button>
                    )}
                  {project.status !== "archived" && (
                    <Button
                      variant="destructive"
                      disabled={busy}
                      onClick={async () => {
                        const confirmed = await confirmDialog({
                          title: "归档这个项目？",
                          description: "归档后项目历史仍保留，当前列表不再展示进行中的条目。",
                          confirmLabel: "确认归档",
                          tone: "danger",
                          icon: Archive,
                        });
                        if (confirmed) {
                          archiveProject.mutate({
                            projectId,
                            expectedVersion: project.version,
                            reason: "负责人归档项目",
                          });
                        }
                      }}
                    >
                      <Archive />
                      归档
                    </Button>
                  )}
                </div>
              </section>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function OverviewSection({
  label,
  value,
}: {
  label: string;
  value?: string | null;
}) {
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
        {label}
      </h3>
      <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-700">
        {value || "尚未填写。负责人可在项目设置中补充。"}
      </p>
    </section>
  );
}

function Metric({
  title,
  value,
  detail,
  icon: Icon,
  tone = "blue",
}: {
  title: string;
  value: string | number;
  detail: string;
  icon: typeof Clock3;
  tone?: "blue" | "amber" | "green" | "red";
}) {
  const toneClass = {
    blue: "bg-red-50 text-red-600",
    amber: "bg-amber-50 text-amber-600",
    green: "bg-emerald-50 text-emerald-600",
    red: "bg-red-50 text-red-600",
  }[tone];
  return (
    <Card className="rounded-2xl border-zinc-200 shadow-sm">
      <CardContent className="flex items-center gap-3 p-4">
        <div className={`rounded-xl p-2.5 ${toneClass}`}>
          <Icon className="h-5 w-5" />
        </div>
        <div>
          <p className="text-xs text-zinc-500">{title}</p>
          <p className="text-xl font-bold text-zinc-900">{value}</p>
          <p className="text-[11px] text-zinc-400">{detail}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function AttentionItem({
  title,
  detail,
  action,
  tone = "amber",
  onClick,
}: {
  title: string;
  detail: string;
  action: string;
  tone?: "amber" | "violet";
  onClick: () => void;
}) {
  return (
    <div
      className={`rounded-xl border p-3 ${
        tone === "violet"
          ? "border-violet-200 bg-violet-50"
          : "border-amber-200 bg-amber-50"
      }`}
    >
      <p className="text-sm font-semibold text-zinc-900">{title}</p>
      <p className="mt-1 text-xs leading-5 text-zinc-500">{detail}</p>
      <button
        type="button"
        className={`mt-2 text-xs font-semibold ${
          tone === "violet" ? "text-violet-700" : "text-amber-700"
        }`}
        onClick={onClick}
      >
        {action} →
      </button>
    </div>
  );
}
