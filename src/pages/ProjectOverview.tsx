import { isBrowserProject } from "@/components/project/fusion/demo/enabled";
import { riskCounts } from "../../domain/project/riskStatus";
import { useState } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router";
import {
  ArrowLeft,
  Trash2,
  Download,
  Upload,
  Loader2,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { findProjectDetailTab, projectDetailTabs } from "@/components/project/projectDetailTabs";
import { useProjectLocal } from "@/components/project/fusion/localState";
import {
  presentationValues,
  useProjectSessionSync,
  type Presentation,
  type ProjectDetail,
} from "@/components/project/fusion/catalog";
import { FusionOverview } from "@/components/project/fusion/Overview";
import {
  FusionPlan,
  FusionRequirements,
} from "@/components/project/fusion/PlanRequirements";
import { RiskTabEditors, useRiskTabLeave } from "@/features/project/risk/useRiskTabLeave";
import { FusionRisks } from "@/components/project/fusion/Risks";
import { FusionLibrary } from "@/components/project/fusion/Library";
import { FusionOrganizer } from "@/components/project/fusion/Organizer";
import { PlanEntrance } from "@/components/project/fusion/PlanEntrance";
import { ProjectExport } from "@/components/project/fusion/ProjectExport";
import "@/components/project/fusion/project.css";
import "@/components/project/fusion/ProjectShell.css";
import "@/components/project/fusion/ShellIntegration.css";

export default function ProjectOverview() {
  useProjectSessionSync();
  const id = Number(useParams().projectId);
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false, staleTime: 0 });
  const detail = trpc.project.get.useQuery(
    { projectId: id },
    {
      enabled: Number.isSafeInteger(id) && id > 0 && !!flags.data?.projectSpace,
      retry: false,
    }
  );
  if (flags.isLoading || detail.isLoading)
    return (
      <p className="fusion-empty" role="status">
        <Loader2 className="inline animate-spin" size={18} /> 加载项目中…
      </p>
    );
  const denied =
    detail.error?.data?.code === "NOT_FOUND" ||
    detail.error?.data?.code === "FORBIDDEN";
  if (!detail.data || denied || flags.isError || !flags.data?.projectSpace)
    return (
      <section className="fusion fusion-panel text-center space-y-4">
        <h1>
          {denied
            ? "项目不存在或无权访问"
            : flags.isError || flags.data?.projectSpace
              ? "项目未能加载"
              : "项目空间尚未开放"}
        </h1>
        <Button asChild variant="outline">
          <Link to="/projects">返回列表</Link>
        </Button>
        {denied && Number.isSafeInteger(id) && id > 0 && (
          <Button asChild className="ml-2">
            <Link to={"/access?view=new&project=" + id}>申请访问</Link>
          </Button>
        )}
        {!denied && (flags.isError || detail.isError) && (
          <Button
            variant="link"
            onClick={() =>
              void (flags.isError ? flags.refetch() : detail.refetch())
            }
          >
            重试
          </Button>
        )}
      </section>
    );
  return <ProjectContent key={id} detail={detail.data} />;
}

function ProjectContent({ detail }: { detail: ProjectDetail }) {
  const { project, abilities } = detail;
  const id = project.id;
  const { user } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [exportOpen, setExportOpen] = useState(false);
  const confirm = useConfirm();
  const notify = useNotify();
  const [extra, saveExtra] = useProjectLocal<Presentation>(
    id,
    "presentation",
    {}
  );
  const [localUpdate] = useProjectLocal<string | null>(
    id,
    "localUpdatedAt",
    null
  );
  const updatedAt = Math.max(
    new Date(project.updatedAt || 0).getTime(),
    Date.parse(localUpdate || "") || 0
  );
  const [riskExtra] = useProjectLocal<Record<string, { hidden?: boolean }>>(
    id,
    "riskExtras",
    {}
  );
  const risks = trpc.projectRisk.list.useQuery(
    { projectId: id },
    { retry: false, staleTime: 0 }
  );
  const rawTab =
    params.get("tab") || location.pathname.split("/")[3] || "overview";
  const allowed = projectDetailTabs.filter(tab => tab.id !== "ai" || abilities.canEdit);
  const active = findProjectDetailTab(rawTab, allowed)?.id ?? "overview";
  const common = { projectId: id, canEdit: abilities.canEdit };
  const values = presentationValues(detail, extra);
  const riskCount = riskCounts((risks.data ?? []).filter(risk => !isBrowserProject(id) || !riskExtra[risk.id]?.hidden)).unclosed;
  const riskTab = useRiskTabLeave(active === "risks");
  function changeTab(tab: string) {
    void riskTab.leave(() => navigate({
      pathname: `/projects/${id}`,
      search: tab === "overview" ? "" : `?tab=${tab}`,
    }));
  }
  if (extra.removedAt)
    return (
      <section className="fusion fusion-panel">
        <h1>{project.name}</h1>
        <p>项目记录已从当前浏览器的项目列表移除。</p>
        <div className="fusion-actions">
          <Button asChild variant="outline">
            <Link to="/projects">返回列表</Link>
          </Button>
          {abilities.canManage && (
            <Button
              onClick={() =>
                saveExtra(previous => ({ ...previous, removedAt: undefined }))
              }
            >
              恢复项目记录
            </Button>
          )}
        </div>
      </section>
    );
  return (
    <div className="fusion fusion-detail-page">
      <header className="p1-heading">
        <div>
          <Link to="/projects" className="p1-back">
            <ArrowLeft size={15} />
            返回列表
          </Link>
          <h1>{project.name}</h1>
        </div>
        <div className="p1-actions">
          {abilities.canEdit ? (
            <>
              <Button variant="outline" onClick={() => setExportOpen(true)}>
                <Download />
                导出项目资料
              </Button>
              <Button
                onClick={() => void riskTab.leave(() => navigate(`/projects/${id}?tab=ai&step=input`))}
              >
                <Upload />
                上传并AI整理
              </Button>
            </>
          ) : (
            <span className="text-sm text-slate-500">项目只读查看</span>
          )}
        </div>
      </header>
      <div className="p3-project-header-status">
        <span
          className={
            "p2-status " +
            (values.status === "受阻"
              ? "blocked"
              : values.status === "进行中"
                ? "active"
                : "done")
          }
        >
          {values.status}
        </span>
        <span>
          当前阶段：<strong>{values.stage}</strong>
        </span>
        <span>
          最后更新：
          {updatedAt
            ? new Date(updatedAt)
                .toLocaleString("zh-CN", {
                  hour12: false,
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })
                .replaceAll("/", "-")
            : "—"}
        </span>
      </div>
      <Tabs
        className="fusion-tab-layout"
        key={id}
        value={active}
        onValueChange={changeTab}
      >
        <PlanEntrance
          className="p25-project-nav"
          items="[role=tab]"
          motionKey={active}
        >
          <TabsList
            style={
              { "--fusion-tab-count": allowed.length } as React.CSSProperties
            }
            className="p3-project-tabs p7-module-tabs"
            aria-label="项目详情页签"
          >
            {allowed.map(({ id: tab, label, icon: Icon }) => (
              <TabsTrigger value={tab} key={tab}>
                <Icon size={17} />
                <span>{label}</span>
                {tab === "risks" && !!riskCount && <small>{riskCount}</small>}
              </TabsTrigger>
            ))}
          </TabsList>
        </PlanEntrance>
        <PlanEntrance
          className="p25-project-content"
          motionKey={active}
          items=".fo-summary,.fo-side>section,.fo-arch,.fo-person,.fo-key-card,.fo-ai-panel,.fo-review article,.fo-choices>button,.fr-panel,.fr-row,.fl-panel,.fl-sidebar"
        >
          <TabsContent value="overview">
            <FusionOverview {...common} />
          </TabsContent>
          <TabsContent value="plan">
            <FusionPlan {...common} />
          </TabsContent>
          <TabsContent value="requirements">
            <FusionRequirements {...common} />
          </TabsContent>
          <TabsContent value="risks">
            <RiskTabEditors.Provider value={riskTab.editors}>
              <FusionRisks {...common} />
            </RiskTabEditors.Provider>
          </TabsContent>
          <TabsContent value="sources">
            <FusionLibrary {...common} />
          </TabsContent>
          {abilities.canEdit && (
            <TabsContent value="ai">
              <FusionOrganizer {...common} />
            </TabsContent>
          )}
        </PlanEntrance>
      </Tabs>
      {abilities.canManage && (
        <div className="p1-danger-zone">
          <span>项目整体删除限项目负责人及管理员，关联资料不级联删除。</span>
          <Button
            variant="ghost"
            className="text-sm text-red-700"
            onClick={async () => {
              if (
                !(await confirm({
                  title: "删除这个项目？",
                  description: project.name,
                  confirmLabel: "删除",
                  tone: "danger",
                }))
              )
                return;
              saveExtra(previous => ({
                ...previous,
                removedAt: new Date().toISOString(),
              }));
              notify.success("已从本机项目列表移除");
              navigate("/projects");
            }}
          >
            <Trash2 size={14} />
            删除项目记录
          </Button>
        </div>
      )}
      {exportOpen && abilities.canEdit && user && (
        <ProjectExport
          detail={detail}
          userId={user.id}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}
