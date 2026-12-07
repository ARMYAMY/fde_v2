import { useMemo, useState } from "react";
import {
  ArrowLeft,
  AlertTriangle,
  BadgeCheck,
  Box,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  CloudUpload,
  FileCode2,
  GitPullRequest,
  Pencil,
  Plus,
  Rocket,
  TestTube2,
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
import { Textarea } from "@/components/ui/textarea";
import { ProjectGithubPanel } from "./ProjectGithubPanel";
import { ProjectMiniMetric, ProjectPageHeader } from "./ProjectPageChrome";

type Member = { userId: number; username: string; displayName: string | null };
type Props = {
  projectId: number;
  projectVersion: number;
  canEdit: boolean;
  canManage: boolean;
  members: Member[];
  githubEnabled: boolean;
  onChanged: () => Promise<void>;
};

const ENVIRONMENT_TYPE_LABELS: Record<string, string> = {
  development: "开发",
  test: "测试",
  staging: "预发布",
  production: "生产",
  other: "其他",
};

const STATUS: Record<string, { label: string; className: string }> = {
  draft: {
    label: "草稿",
    className: "border-zinc-200 bg-zinc-50 text-zinc-700",
  },
  testing: {
    label: "测试中",
    className: "border-amber-200 bg-amber-50 text-amber-700",
  },
  released: {
    label: "已发布",
    className: "border-red-200 bg-red-50 text-red-700",
  },
  accepted: {
    label: "客户已验收",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  deprecated: {
    label: "已废弃",
    className: "border-zinc-200 bg-zinc-100 text-zinc-500",
  },
};

const blankVersion = {
  versionNo: "",
  name: "",
  scope: "",
  ownerUserId: "",
  plannedReleaseDate: "",
  knownIssues: "",
  customerFeedback: "",
  requirementIds: [] as number[],
};
const blankArtifact = {
  artifactType: "demo",
  name: "",
  externalUrl: "",
  description: "",
};
const blankTest = {
  name: "",
  testType: "functional",
  scope: "",
  environment: "",
  passedCount: "0",
  failedCount: "0",
  conclusion: "",
  executedAt: "",
};
const blankDeployment = {
  environmentType: "test",
  environmentName: "",
  deploymentUrl: "",
  revision: "",
  verificationConclusion: "",
  rollbackRevision: "",
  deployedAt: new Date().toISOString().slice(0, 10),
};

export function ProjectDeliveryPanel({
  projectId,
  projectVersion,
  canEdit,
  canManage,
  members,
  githubEnabled,
  onChanged,
}: Props) {
  const utils = trpc.useUtils();
  const versions = trpc.delivery.listVersions.useQuery(
    { projectId },
    { retry: false }
  );
  const requirements = trpc.requirement.list.useQuery(
    { projectId },
    { retry: false }
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const detail = trpc.delivery.getVersion.useQuery(
    { deliveryVersionId: selectedId ?? 0 },
    { enabled: !!selectedId, retry: false }
  );
  const trace = trpc.delivery.trace.useQuery(
    { projectId, deliveryVersionId: selectedId ?? undefined },
    { enabled: !!selectedId, retry: false }
  );
  const [panel, setPanel] = useState<
    "version" | "artifact" | "test" | "deployment" | "requirements" | null
  >(null);
  const [editingVersionId, setEditingVersionId] = useState<number | null>(null);
  const [editingArtifactId, setEditingArtifactId] = useState<number | null>(
    null
  );
  const [editingTestId, setEditingTestId] = useState<number | null>(null);
  const [versionForm, setVersionForm] = useState(blankVersion);
  const [artifactForm, setArtifactForm] = useState(blankArtifact);
  const [testForm, setTestForm] = useState(blankTest);
  const [deploymentForm, setDeploymentForm] = useState(blankDeployment);
  const [linkedRequirements, setLinkedRequirements] = useState<number[]>([]);
  const [error, setError] = useState("");

  const createVersion = trpc.delivery.createVersion.useMutation();
  const updateVersion = trpc.delivery.updateVersion.useMutation();
  const setRequirements = trpc.delivery.setRequirements.useMutation();
  const addArtifact = trpc.delivery.addArtifact.useMutation();
  const updateArtifact = trpc.delivery.updateArtifact.useMutation();
  const addTest = trpc.delivery.addTestRecord.useMutation();
  const updateTest = trpc.delivery.updateTestRecord.useMutation();
  const addDeployment = trpc.delivery.addDeployment.useMutation();
  const changeStatus = trpc.delivery.changeStatus.useMutation();

  const selected = detail.data;
  const readiness = useMemo(() => {
    if (!selected) return { value: 0, missing: [] as string[] };
    const checks = [
      { ok: selected.requirements.some(item => !item.deletedAt || ["accepted", "deprecated"].includes(selected.status)), label: "关联正式需求" },
      { ok: selected.artifacts.length > 0, label: "添加交付物" },
      { ok: selected.tests.length > 0, label: "填写测试记录" },
      {
        ok:
          selected.tests.length > 0 &&
          selected.tests.every(item => item.failedCount === 0),
        label: "解决失败测试",
      },
      {
        ok: selected.deployments.some(item => item.status === "deployed"),
        label: "填写有效部署记录",
      },
      { ok: Boolean(selected.customerFeedback?.trim()), label: "记录客户反馈" },
      {
        ok: Boolean(selected.acceptanceConclusion?.trim()),
        label: "填写验收结论",
      },
    ];
    return {
      value: Math.round(
        (checks.filter(item => item.ok).length / checks.length) * 100
      ),
      missing: checks.filter(item => !item.ok).map(item => item.label),
    };
  }, [selected]);
  const deliveryStats = useMemo(() => {
    const items = versions.data ?? [];
    return {
      total: items.length,
      accepted: items.filter(item => item.status === "accepted").length,
      incomplete: items.filter(item => item.warnings.length > 0).length,
      failedTests: items.reduce(
        (total, version) =>
          total +
          version.tests.reduce((sum, item) => sum + item.failedCount, 0),
        0
      ),
    };
  }, [versions.data]);

  const refresh = async () => {
    await Promise.all([
      utils.delivery.listVersions.invalidate({ projectId }),
      utils.delivery.getVersion.invalidate(),
      utils.delivery.trace.invalidate(),
      utils.projectMemory.timeline.invalidate(),
      utils.projectMemory.progressTimeline.invalidate(),
      onChanged(),
    ]);
  };
  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    setError("");
    try {
      await work();
      await refresh();
      done?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  };
  const openCreate = () => {
    setEditingVersionId(null);
    setVersionForm(blankVersion);
    setPanel("version");
  };
  const openEdit = () => {
    if (!selected) return;
    setEditingVersionId(selected.id);
    setVersionForm({
      versionNo: selected.versionNo,
      name: selected.name,
      scope: selected.scope,
      ownerUserId: selected.ownerUserId ? String(selected.ownerUserId) : "",
      plannedReleaseDate: selected.plannedReleaseDate ?? "",
      knownIssues: selected.knownIssues ?? "",
      customerFeedback: selected.customerFeedback ?? "",
      requirementIds: selected.requirements.filter(item => !item.deletedAt).map(item => item.id),
    });
    setPanel("version");
  };
  const saveVersion = () => {
    if (selected && editingVersionId === selected.id) {
      return run(
        () =>
          updateVersion.mutateAsync({
            deliveryVersionId: selected.id,
            expectedVersion: selected.version,
            expectedProjectVersion: projectVersion,
            versionNo: versionForm.versionNo,
            name: versionForm.name,
            scope: versionForm.scope,
            ownerUserId: versionForm.ownerUserId
              ? Number(versionForm.ownerUserId)
              : null,
            plannedReleaseDate: versionForm.plannedReleaseDate || null,
            knownIssues: versionForm.knownIssues || null,
            customerFeedback: versionForm.customerFeedback || null,
          }),
        () => setPanel(null)
      );
    }
    return run(
      async () => {
        const created = await createVersion.mutateAsync({
          projectId,
          expectedProjectVersion: projectVersion,
          versionNo: versionForm.versionNo,
          name: versionForm.name,
          scope: versionForm.scope,
          ownerUserId: versionForm.ownerUserId
            ? Number(versionForm.ownerUserId)
            : null,
          plannedReleaseDate: versionForm.plannedReleaseDate || null,
          requirementIds: versionForm.requirementIds,
        });
        setSelectedId(created.id);
      },
      () => setPanel(null)
    );
  };
  const openCreateArtifact = () => {
    setEditingArtifactId(null);
    setArtifactForm(blankArtifact);
    setPanel("artifact");
  };
  const openEditArtifact = (
    item: NonNullable<typeof selected>["artifacts"][number]
  ) => {
    setEditingArtifactId(item.id);
    setArtifactForm({
      artifactType: item.artifactType,
      name: item.name,
      externalUrl: item.externalUrl ?? "",
      description: item.description ?? "",
    });
    setPanel("artifact");
  };
  const saveArtifact = () => {
    if (!selected) return;
    const editing = selected.artifacts.find(
      item => item.id === editingArtifactId
    );
    return run(
      () =>
        editing
          ? updateArtifact.mutateAsync({
              artifactId: editing.id,
              expectedVersion: editing.version,
              expectedProjectVersion: projectVersion,
              artifactType: artifactForm.artifactType as
                | "demo"
                | "document"
                | "prompt"
                | "repository"
                | "deployment"
                | "script"
                | "other",
              name: artifactForm.name,
              externalUrl: artifactForm.externalUrl || null,
              description: artifactForm.description || null,
            })
          : addArtifact.mutateAsync({
              deliveryVersionId: selected.id,
              expectedProjectVersion: projectVersion,
              artifactType: artifactForm.artifactType as
                | "demo"
                | "document"
                | "prompt"
                | "repository"
                | "deployment"
                | "script"
                | "other",
              name: artifactForm.name,
              externalUrl: artifactForm.externalUrl || null,
              description: artifactForm.description || null,
            }),
      () => setPanel(null)
    );
  };
  const openCreateTest = () => {
    setEditingTestId(null);
    setTestForm(blankTest);
    setPanel("test");
  };
  const openEditTest = (
    item: NonNullable<typeof selected>["tests"][number]
  ) => {
    setEditingTestId(item.id);
    setTestForm({
      name: item.name,
      testType: item.testType,
      scope: item.scope ?? "",
      environment: item.environment ?? "",
      passedCount: String(item.passedCount),
      failedCount: String(item.failedCount),
      conclusion: item.conclusion ?? "",
      executedAt: item.executedAt
        ? new Date(item.executedAt).toISOString().slice(0, 10)
        : "",
    });
    setPanel("test");
  };
  const saveTest = () => {
    if (!selected) return;
    const editing = selected.tests.find(item => item.id === editingTestId);
    const values = {
      expectedProjectVersion: projectVersion,
      name: testForm.name,
      testType: testForm.testType,
      scope: testForm.scope || null,
      environment: testForm.environment || null,
      passedCount: Number(testForm.passedCount) || 0,
      failedCount: Number(testForm.failedCount) || 0,
      conclusion: testForm.conclusion || null,
      executedAt: testForm.executedAt
        ? new Date(`${testForm.executedAt}T00:00:00`)
        : null,
    };
    return run(
      () =>
        editing
          ? updateTest.mutateAsync({
              testRecordId: editing.id,
              expectedVersion: editing.version,
              ...values,
            })
          : addTest.mutateAsync({
              deliveryVersionId: selected.id,
              ...values,
            }),
      () => setPanel(null)
    );
  };

  if (versions.isLoading)
    return (
      <div className="py-16 text-center text-sm text-zinc-500">
        正在加载交付版本…
      </div>
    );
  if (versions.error)
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        {versions.error.message}
      </div>
    );

  return (
    <div className="space-y-5">
      {!selectedId && (
        <>
          <ProjectPageHeader
            title="交付版本"
            description="把需求、Demo、代码、测试、部署和客户反馈围绕版本组织起来。AI可以生成草稿，项目成员仍可继续补充。"
            action={
              canEdit ? (
                <Button onClick={openCreate}>
                  <Plus />
                  创建交付版本
                </Button>
              ) : undefined
            }
          />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <ProjectMiniMetric
              icon={Box}
              tone="red"
              label="交付版本"
              value={deliveryStats.total}
              detail="包含历史版本"
            />
            <ProjectMiniMetric
              icon={BadgeCheck}
              tone="green"
              label="客户已验收"
              value={deliveryStats.accepted}
              detail="已完成交付闭环"
            />
            <ProjectMiniMetric
              icon={TestTube2}
              tone="amber"
              label="测试失败项"
              value={deliveryStats.failedTests}
              detail="阻塞版本验收"
              warn={deliveryStats.failedTests > 0}
            />
            <ProjectMiniMetric
              icon={AlertTriangle}
              tone="violet"
              label="待补完整信息"
              value={deliveryStats.incomplete}
              detail="缺资料或存在问题"
              warn={deliveryStats.incomplete > 0}
            />
          </div>
        </>
      )}
      {!selectedId && githubEnabled && (
        <ProjectGithubPanel
          projectId={projectId}
          projectVersion={projectVersion}
          canManage={canManage}
          onChanged={onChanged}
        />
      )}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {!versions.data?.length ? (
        <Card>
          <CardContent className="py-16 text-center">
            <Rocket className="mx-auto h-10 w-10 text-zinc-300" />
            <h3 className="mt-3 font-semibold">还没有交付版本</h3>
            <p className="mt-1 text-sm text-zinc-500">
              创建第一版，明确这一版解决哪些需求、交付哪些内容。
            </p>
            {canEdit && (
              <Button className="mt-5" onClick={openCreate}>
                <Plus />
                创建第一版
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-5">
          <div className={selectedId ? "hidden" : "space-y-4"}>
            {versions.data.map(item => (
              <button
                key={item.id}
                onClick={() => setSelectedId(item.id)}
                className="group grid w-full gap-5 rounded-2xl border border-zinc-200 bg-white p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-red-200 hover:shadow-md lg:grid-cols-[1fr_170px_170px_44px]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-lg font-black text-zinc-900">
                      {item.versionNo}
                    </span>
                    <span className="font-semibold text-zinc-800">
                      {item.name}
                    </span>
                    <Badge
                      variant="outline"
                      className={
                        (STATUS[item.status] ?? { className: "" }).className
                      }
                    >
                      {(STATUS[item.status] ?? { label: item.status }).label}
                    </Badge>
                  </div>
                  <p className="mt-2 line-clamp-2 text-sm leading-6 text-zinc-500">
                    {item.scope}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {item.requirementLinks.slice(0, 4).map(link => (
                      <span
                        key={link.requirementId}
                        className="rounded-lg bg-zinc-100 px-2 py-1 text-[11px] text-zinc-600"
                      >
                        REQ-{String(link.requirementId).padStart(3, "0")}
                      </span>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs text-zinc-400">测试结果</p>
                  <p className="mt-2 text-sm font-semibold text-zinc-800">
                    {item.tests.reduce(
                      (sum, test) => sum + test.passedCount,
                      0
                    ) > 0
                      ? `${item.tests.reduce((sum, test) => sum + test.passedCount, 0)}项通过`
                      : "暂无测试"}
                  </p>
                  <p
                    className={`mt-1 text-xs ${item.tests.some(test => test.failedCount > 0) ? "text-red-600" : "text-zinc-400"}`}
                  >
                    {item.tests.some(test => test.failedCount > 0)
                      ? `${item.tests.reduce((sum, test) => sum + test.failedCount, 0)}项失败`
                      : "无失败项"}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-400">完整度检查</p>
                  {item.warnings.length ? (
                    <>
                      <p className="mt-2 text-sm font-medium text-amber-700">
                        {item.warnings.length}项待补充
                      </p>
                      <p className="mt-1 line-clamp-1 text-xs text-zinc-400">
                        {item.warnings[0]}
                      </p>
                    </>
                  ) : (
                    <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-emerald-700">
                      <CheckCircle2 className="h-4 w-4" />
                      资料完整
                    </p>
                  )}
                </div>
                <div className="flex items-center justify-end">
                  <ChevronRight className="h-5 w-5 text-zinc-300 transition group-hover:translate-x-1 group-hover:text-red-500" />
                </div>
              </button>
            ))}
          </div>
          <div className={selectedId ? "space-y-4" : "hidden"}>
            <button
              onClick={() => setSelectedId(null)}
              className="flex items-center gap-2 text-sm text-zinc-500 hover:text-zinc-900"
            >
              <ArrowLeft className="h-4 w-4" />
              返回交付版本
            </button>
            {detail.isLoading || !selected ? (
              <Card>
                <CardContent className="py-20 text-center text-sm text-zinc-400">
                  正在加载版本详情…
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                <Card className="overflow-hidden rounded-2xl border-zinc-200 shadow-sm">
                  <CardHeader className="bg-zinc-950 px-6 py-6 text-white">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="flex items-center gap-2">
                          <CardTitle className="text-2xl font-black text-white">
                            {selected.versionNo} · {selected.name}
                          </CardTitle>
                          <Badge
                            variant="outline"
                            className={
                              (STATUS[selected.status] ?? { className: "" })
                                .className
                            }
                          >
                            {
                              (
                                STATUS[selected.status] ?? {
                                  label: selected.status,
                                }
                              ).label
                            }
                          </Badge>
                        </div>
                        <p className="mt-2 max-w-3xl whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                          {selected.scope}
                        </p>
                      </div>
                      {canEdit &&
                        !["accepted", "deprecated"].includes(
                          selected.status
                        ) && (
                          <Button
                            variant="outline"
                            className="border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800 hover:text-white"
                            onClick={openEdit}
                          >
                            编辑版本
                          </Button>
                        )}
                    </div>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="grid divide-y divide-zinc-100 md:grid-cols-4 md:divide-x md:divide-y-0">
                      <DeliveryDetailMetric
                        label="负责人"
                        value={
                          members.find(
                            member => member.userId === selected.ownerUserId
                          )?.displayName ||
                          members.find(
                            member => member.userId === selected.ownerUserId
                          )?.username ||
                          "待分配"
                        }
                      />
                      <DeliveryDetailMetric
                        label="计划发布日期"
                        value={selected.plannedReleaseDate || "尚未填写"}
                      />
                      <DeliveryDetailMetric
                        label="部署环境"
                        value={
                          selected.deployments[0]?.environmentName || "尚未配置"
                        }
                      />
                      <DeliveryDetailMetric
                        label="交付完整度"
                        value={`${readiness.value}%`}
                      />
                    </div>
                    {readiness.missing.length > 0 && (
                      <div className="flex flex-wrap gap-2 border-t border-zinc-100 p-4">
                        {readiness.missing.map(item => (
                          <Badge
                            key={item}
                            variant="outline"
                            className="border-amber-200 bg-amber-50 text-amber-700"
                          >
                            <AlertTriangle className="mr-1 h-3 w-3" />
                            {item}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <GitPullRequest className="h-4 w-4" />
                      需求实现链路
                    </CardTitle>
                    <p className="text-sm text-zinc-500">
                      根据正式关联自动生成，不需要重复录入。
                    </p>
                  </CardHeader>
                  <CardContent>
                    {trace.isLoading ? (
                      <p className="text-sm text-zinc-400">
                        正在整理实现链路…
                      </p>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-4 lg:grid-cols-7">
                        <TraceStep
                          label="需求"
                          count={trace.data?.requirements.length ?? 0}
                          missing="尚未关联需求"
                        />
                        <TraceStep
                          label="决策"
                          count={trace.data?.decisions.length ?? 0}
                          missing="尚未关联决策"
                        />
                        <TraceStep
                          label="任务"
                          count={trace.data?.tasks.length ?? 0}
                          missing="尚未关联实现任务"
                        />
                        <TraceStep
                          label="代码"
                          count={trace.data?.codeEvents.length ?? 0}
                          missing="尚未关联代码记录"
                        />
                        <TraceStep
                          label="交付"
                          count={trace.data?.versions.length ?? 0}
                          missing="缺少交付版本"
                        />
                        <TraceStep
                          label="测试"
                          count={trace.data?.tests.length ?? 0}
                          missing="缺少测试记录"
                          warning={
                            trace.data?.tests.some(
                              item => item.failedCount > 0
                            ) === true
                          }
                        />
                        <TraceStep
                          label="部署"
                          count={trace.data?.deployments.length ?? 0}
                          missing="尚未填写部署"
                        />
                      </div>
                    )}
                    {trace.data?.tasks.some(task => task.deletedAt) && (
                      <ul className="mt-2 text-sm text-zinc-500" aria-label="历史任务引用">
                        {trace.data.tasks.filter(task => task.deletedAt).map(task =>
                          <li key={task.id}>{task.code} · {task.title}（已删除）</li>
                        )}
                      </ul>
                    )}
                  </CardContent>
                </Card>
                <div className="grid gap-4 lg:grid-cols-2">
                  <Section
                    title="本版解决的需求"
                    icon={ClipboardCheck}
                    action={
                      canEdit
                        ? () => {
                            setLinkedRequirements(
                              selected.requirements.filter(item => !item.deletedAt).map(item => item.id)
                            );
                            setPanel("requirements");
                          }
                        : undefined
                    }
                    actionText="管理关联"
                  >
                    {selected.requirements.length ? (
                      <div className="space-y-2">
                        {selected.requirements.map(item => (
                          <div
                            key={item.id}
                            className="rounded-lg bg-zinc-50 p-3 text-sm"
                          >
                            <strong>{item.code}</strong> {item.title} {item.deletedAt && <span className="text-xs text-zinc-500">已删除</span>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <Empty text="尚未关联需求" />
                    )}
                  </Section>
                  <Section
                    title="交付物"
                    icon={FileCode2}
                    action={canEdit ? openCreateArtifact : undefined}
                  >
                    {selected.artifacts.length ? (
                      <div className="space-y-2">
                        {selected.artifacts.map(item => (
                          <div
                            key={item.id}
                            className="rounded-lg border p-3 text-sm"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <strong>{item.name}</strong>
                              <div className="flex items-center gap-1">
                                <Badge variant="secondary">
                                  {artifactLabel(item.artifactType)}
                                </Badge>
                                {canEdit &&
                                  !["accepted", "deprecated"].includes(
                                    selected.status
                                  ) && (
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      className="h-7 w-7"
                                      aria-label={`编辑${item.name}`}
                                      onClick={() => openEditArtifact(item)}
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </Button>
                                  )}
                              </div>
                            </div>
                            {item.description && (
                              <p className="mt-1 text-zinc-500">
                                {item.description}
                              </p>
                            )}
                            {item.externalUrl && (
                              <a
                                className="mt-1 block truncate text-red-600 hover:underline"
                                href={item.externalUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {item.externalUrl}
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <Empty text="尚未添加Demo、文档、Prompt或代码" />
                    )}
                  </Section>
                  <Section
                    title="测试记录"
                    icon={TestTube2}
                    action={canEdit ? openCreateTest : undefined}
                  >
                    {selected.tests.length ? (
                      <div className="space-y-2">
                        {selected.tests.map(item => (
                          <div
                            key={item.id}
                            className="rounded-lg border p-3 text-sm"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <strong>{item.name}</strong>
                              <div className="flex items-center gap-1">
                                <span
                                  className={
                                    item.failedCount
                                      ? "text-red-600"
                                      : "text-emerald-600"
                                  }
                                >
                                  {item.passedCount}通过 / {item.failedCount}
                                  失败
                                </span>
                                {canEdit &&
                                  !["accepted", "deprecated"].includes(
                                    selected.status
                                  ) && (
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      className="h-7 w-7"
                                      aria-label={`编辑${item.name}`}
                                      onClick={() => openEditTest(item)}
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </Button>
                                  )}
                              </div>
                            </div>
                            {item.conclusion && (
                              <p className="mt-1 text-zinc-500">
                                {item.conclusion}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <Empty text="尚未填写测试范围和结果" />
                    )}
                  </Section>
                  <Section
                    title="部署记录"
                    icon={CloudUpload}
                    action={
                      canEdit
                        ? () => {
                            setDeploymentForm(blankDeployment);
                            setPanel("deployment");
                          }
                        : undefined
                    }
                  >
                    {selected.deployments.length ? (
                      <div className="space-y-2">
                        {selected.deployments.map(item => (
                          <div
                            key={item.id}
                            className="rounded-lg border p-3 text-sm"
                          >
                            <div className="flex justify-between">
                              <strong>{item.environmentName}</strong>
                              <Badge variant="secondary">
                                {ENVIRONMENT_TYPE_LABELS[item.environmentType] ?? item.environmentType}
                              </Badge>
                            </div>
                            {item.revision && (
                              <p className="mt-1 text-zinc-500">
                                版本：{item.revision}
                              </p>
                            )}
                            {item.deploymentUrl && (
                              <a
                                className="mt-1 block truncate text-red-600 hover:underline"
                                href={item.deploymentUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {item.deploymentUrl}
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <Empty text="尚未记录部署环境和版本" />
                    )}
                  </Section>
                </div>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">客户反馈与验收</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Info label="客户反馈" value={selected.customerFeedback} />
                    <Info
                      label="验收结论"
                      value={selected.acceptanceConclusion}
                    />
                    {canManage && (
                      <div className="flex flex-wrap gap-2 border-t pt-4">
                        {selected.status === "draft" && (
                          <Button
                            onClick={() =>
                              run(() =>
                                changeStatus.mutateAsync({
                                  deliveryVersionId: selected.id,
                                  expectedVersion: selected.version,
                                  expectedProjectVersion: projectVersion,
                                  status: "testing",
                                })
                              )
                            }
                          >
                            进入测试
                          </Button>
                        )}
                        {selected.status === "testing" && (
                          <Button
                            onClick={() =>
                              run(() =>
                                changeStatus.mutateAsync({
                                  deliveryVersionId: selected.id,
                                  expectedVersion: selected.version,
                                  expectedProjectVersion: projectVersion,
                                  status: "released",
                                })
                              )
                            }
                          >
                            标记已发布
                          </Button>
                        )}
                        {selected.status === "released" && (
                          <Button
                            className="bg-emerald-600 hover:bg-emerald-700"
                            onClick={() => {
                              const conclusion = window
                                .prompt("请填写客户验收结论")
                                ?.trim();
                              if (conclusion)
                                run(() =>
                                  changeStatus.mutateAsync({
                                    deliveryVersionId: selected.id,
                                    expectedVersion: selected.version,
                                    expectedProjectVersion: projectVersion,
                                    status: "accepted",
                                    acceptanceConclusion: conclusion,
                                  })
                                );
                            }}
                          >
                            <CheckCircle2 />
                            确认客户验收
                          </Button>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}
          </div>
        </div>
      )}

      <Sheet
        open={panel === "version"}
        onOpenChange={open => !open && setPanel(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>
              {editingVersionId ? "编辑交付版本" : "创建交付版本"}
            </SheetTitle>
            <SheetDescription>
              先填写版本范围；测试、部署和客户反馈可随后逐项补充。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                版本号
                <Input
                  className="mt-1"
                  value={versionForm.versionNo}
                  onChange={event =>
                    setVersionForm(v => ({
                      ...v,
                      versionNo: event.target.value,
                    }))
                  }
                  placeholder="例如 V1.0"
                />
              </label>
              <label className="text-sm font-medium">
                版本名称
                <Input
                  className="mt-1"
                  value={versionForm.name}
                  onChange={event =>
                    setVersionForm(v => ({ ...v, name: event.target.value }))
                  }
                />
              </label>
            </div>
            <label className="block text-sm font-medium">
              交付范围
              <Textarea
                className="mt-1 min-h-28"
                value={versionForm.scope}
                onChange={event =>
                  setVersionForm(v => ({ ...v, scope: event.target.value }))
                }
              />
            </label>
            {editingVersionId && (
              <>
                <label className="block text-sm font-medium">
                  已知问题
                  <Textarea
                    className="mt-1"
                    value={versionForm.knownIssues}
                    onChange={event =>
                      setVersionForm(v => ({
                        ...v,
                        knownIssues: event.target.value,
                      }))
                    }
                    placeholder="没有可留空"
                  />
                </label>
                <label className="block text-sm font-medium">
                  客户反馈
                  <Textarea
                    className="mt-1"
                    value={versionForm.customerFeedback}
                    onChange={event =>
                      setVersionForm(v => ({
                        ...v,
                        customerFeedback: event.target.value,
                      }))
                    }
                    placeholder="记录客户对本版本的反馈"
                  />
                </label>
              </>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                负责人
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={versionForm.ownerUserId}
                  onChange={event =>
                    setVersionForm(v => ({
                      ...v,
                      ownerUserId: event.target.value,
                    }))
                  }
                >
                  <option value="">暂不指定</option>
                  {members.map(member => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName || member.username}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-medium">
                计划发布日期
                <Input
                  type="date"
                  className="mt-1"
                  value={versionForm.plannedReleaseDate}
                  onChange={event =>
                    setVersionForm(v => ({
                      ...v,
                      plannedReleaseDate: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
            <Button
              className="w-full"
              disabled={
                !versionForm.versionNo.trim() ||
                !versionForm.name.trim() ||
                !versionForm.scope.trim()
              }
              onClick={saveVersion}
            >
              保存交付版本
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Sheet
        open={panel === "requirements"}
        onOpenChange={open => !open && setPanel(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>关联正式需求</SheetTitle>
            <SheetDescription>
              需求实现链路将根据这里的正式关系自动生成。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <div className="space-y-2">
              {(requirements.data ?? [])
                .filter(item => item.status !== "rejected")
                .map(item => (
                  <label
                    key={item.id}
                    className="flex gap-2 rounded-lg border p-3 text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={linkedRequirements.includes(item.id)}
                      onChange={event =>
                        setLinkedRequirements(current =>
                          event.target.checked
                            ? [...current, item.id]
                            : current.filter(id => id !== item.id)
                        )
                      }
                    />
                    <span>
                      <strong>{item.code}</strong> {item.title}
                    </span>
                  </label>
                ))}
            </div>
            <Button
              className="w-full"
              disabled={!selected}
              onClick={() =>
                selected &&
                run(
                  () =>
                    setRequirements.mutateAsync({
                      deliveryVersionId: selected.id,
                      expectedVersion: selected.version,
                      expectedProjectVersion: projectVersion,
                      requirementIds: linkedRequirements,
                    }),
                  () => setPanel(null)
                )
              }
            >
              保存需求关联
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Sheet
        open={panel === "artifact"}
        onOpenChange={open => !open && setPanel(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {editingArtifactId ? "编辑交付物" : "添加交付物"}
            </SheetTitle>
            <SheetDescription>
              记录Demo、文档、Prompt、代码仓库或脚本。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              类型
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={artifactForm.artifactType}
                onChange={event =>
                  setArtifactForm(v => ({
                    ...v,
                    artifactType: event.target.value,
                  }))
                }
              >
                <option value="demo">Demo</option>
                <option value="document">文档</option>
                <option value="prompt">Prompt</option>
                <option value="repository">代码仓库</option>
                <option value="deployment">部署入口</option>
                <option value="script">脚本</option>
                <option value="other">其他</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              名称
              <Input
                className="mt-1"
                value={artifactForm.name}
                onChange={event =>
                  setArtifactForm(v => ({ ...v, name: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              外部链接
              <Input
                className="mt-1"
                value={artifactForm.externalUrl}
                onChange={event =>
                  setArtifactForm(v => ({
                    ...v,
                    externalUrl: event.target.value,
                  }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              说明
              <Textarea
                className="mt-1"
                value={artifactForm.description}
                onChange={event =>
                  setArtifactForm(v => ({
                    ...v,
                    description: event.target.value,
                  }))
                }
              />
            </label>
            <Button
              className="w-full"
              disabled={!selected || !artifactForm.name.trim()}
              onClick={saveArtifact}
            >
              {editingArtifactId ? "保存交付物" : "添加交付物"}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Sheet
        open={panel === "test"}
        onOpenChange={open => !open && setPanel(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {editingTestId ? "编辑测试记录" : "添加测试记录"}
            </SheetTitle>
            <SheetDescription>
              必须填写真实执行结果；AI不能虚构测试数据。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              测试名称
              <Input
                className="mt-1"
                value={testForm.name}
                onChange={event =>
                  setTestForm(v => ({ ...v, name: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              测试范围
              <Textarea
                className="mt-1"
                value={testForm.scope}
                onChange={event =>
                  setTestForm(v => ({ ...v, scope: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              执行环境
              <Input
                className="mt-1"
                value={testForm.environment}
                onChange={event =>
                  setTestForm(v => ({ ...v, environment: event.target.value }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                通过数量
                <Input
                  type="number"
                  min={0}
                  className="mt-1"
                  value={testForm.passedCount}
                  onChange={event =>
                    setTestForm(v => ({
                      ...v,
                      passedCount: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="text-sm font-medium">
                失败数量
                <Input
                  type="number"
                  min={0}
                  className="mt-1"
                  value={testForm.failedCount}
                  onChange={event =>
                    setTestForm(v => ({
                      ...v,
                      failedCount: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
            <label className="block text-sm font-medium">
              测试结论
              <Textarea
                className="mt-1"
                value={testForm.conclusion}
                onChange={event =>
                  setTestForm(v => ({ ...v, conclusion: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              执行日期
              <Input
                type="date"
                className="mt-1"
                value={testForm.executedAt}
                onChange={event =>
                  setTestForm(v => ({ ...v, executedAt: event.target.value }))
                }
              />
            </label>
            <Button
              className="w-full"
              disabled={!selected || !testForm.name.trim()}
              onClick={saveTest}
            >
              {editingTestId ? "保存修改" : "保存测试记录"}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Sheet
        open={panel === "deployment"}
        onOpenChange={open => !open && setPanel(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>添加部署记录</SheetTitle>
            <SheetDescription>
              每次部署单独保存，保留环境、版本和回滚信息。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              环境类型
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={deploymentForm.environmentType}
                onChange={event =>
                  setDeploymentForm(v => ({
                    ...v,
                    environmentType: event.target.value,
                  }))
                }
              >
                <option value="development">开发</option>
                <option value="test">测试</option>
                <option value="staging">预发布</option>
                <option value="production">生产</option>
                <option value="other">其他</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              环境名称
              <Input
                className="mt-1"
                value={deploymentForm.environmentName}
                onChange={event =>
                  setDeploymentForm(v => ({
                    ...v,
                    environmentName: event.target.value,
                  }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              访问地址
              <Input
                className="mt-1"
                value={deploymentForm.deploymentUrl}
                onChange={event =>
                  setDeploymentForm(v => ({
                    ...v,
                    deploymentUrl: event.target.value,
                  }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                部署版本
                <Input
                  className="mt-1"
                  value={deploymentForm.revision}
                  onChange={event =>
                    setDeploymentForm(v => ({
                      ...v,
                      revision: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="text-sm font-medium">
                部署日期
                <Input
                  type="date"
                  className="mt-1"
                  value={deploymentForm.deployedAt}
                  onChange={event =>
                    setDeploymentForm(v => ({
                      ...v,
                      deployedAt: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
            <label className="block text-sm font-medium">
              验证结论
              <Textarea
                className="mt-1"
                value={deploymentForm.verificationConclusion}
                onChange={event =>
                  setDeploymentForm(v => ({
                    ...v,
                    verificationConclusion: event.target.value,
                  }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              回滚版本
              <Input
                className="mt-1"
                value={deploymentForm.rollbackRevision}
                onChange={event =>
                  setDeploymentForm(v => ({
                    ...v,
                    rollbackRevision: event.target.value,
                  }))
                }
              />
            </label>
            <Button
              className="w-full"
              disabled={!selected || !deploymentForm.environmentName.trim()}
              onClick={() =>
                selected &&
                run(
                  () =>
                    addDeployment.mutateAsync({
                      deliveryVersionId: selected.id,
                      expectedProjectVersion: projectVersion,
                      environmentType: deploymentForm.environmentType as
                        | "development"
                        | "test"
                        | "staging"
                        | "production"
                        | "other",
                      environmentName: deploymentForm.environmentName,
                      deploymentUrl: deploymentForm.deploymentUrl || null,
                      revision: deploymentForm.revision || null,
                      verificationConclusion:
                        deploymentForm.verificationConclusion || null,
                      rollbackRevision: deploymentForm.rollbackRevision || null,
                      deployedAt: new Date(
                        `${deploymentForm.deployedAt}T00:00:00`
                      ),
                    }),
                  () => setPanel(null)
                )
              }
            >
              保存部署记录
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Section({
  title,
  icon: Icon,
  action,
  actionText = "添加",
  children,
}: {
  title: string;
  icon: typeof Box;
  action?: () => void;
  actionText?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="rounded-2xl border-zinc-200 shadow-sm">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Icon className="h-5 w-5 text-zinc-500" />
            {title}
          </CardTitle>
          {action && (
            <Button size="sm" variant="outline" onClick={action}>
              <Plus className="h-4 w-4" />
              {actionText}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
function DeliveryDetailMetric({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="p-4">
      <p className="text-xs text-zinc-400">{label}</p>
      <p className="mt-1 truncate text-sm font-semibold text-zinc-800">
        {value}
      </p>
    </div>
  );
}
function Empty({ text }: { text: string }) {
  return (
    <p className="rounded-lg bg-zinc-50 p-4 text-sm text-zinc-400">{text}</p>
  );
}
function Info({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <p className="text-xs font-semibold text-zinc-500">{label}</p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-700">
        {value || "待补充"}
      </p>
    </div>
  );
}
function artifactLabel(value: string) {
  return (
    (
      {
        demo: "Demo",
        document: "文档",
        prompt: "Prompt",
        repository: "代码",
        deployment: "部署",
        script: "脚本",
        other: "其他",
      } as Record<string, string>
    )[value] ?? value
  );
}

function TraceStep({
  label,
  count,
  missing,
  warning = false,
}: {
  label: string;
  count: number;
  missing: string;
  warning?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border p-3 ${warning ? "border-red-200 bg-red-50" : count ? "border-red-100 bg-red-50/50" : "border-dashed bg-zinc-50"}`}
    >
      <p className="text-xs font-semibold text-zinc-500">{label}</p>
      <p
        className={`mt-1 text-sm font-medium ${warning ? "text-red-700" : count ? "text-zinc-900" : "text-zinc-400"}`}
      >
        {count ? `${count}项${warning ? "，存在失败" : ""}` : missing}
      </p>
    </div>
  );
}
