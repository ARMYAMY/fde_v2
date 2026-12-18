import { DeleteRiskButton } from "@/features/project/risk/DeleteRiskButton";
import { RiskDeletionCleanup } from "@/features/project/risk/RiskDeletionCleanup";
import { isBrowserProject } from "./demo/enabled";
import { RiskStatusMitigation } from "@/features/project/risk/RiskStatusMitigation";
import { riskCounts } from "../../../../domain/project/riskStatus";
import { RiskPeople } from "./RiskPeople";
import { RiskFieldEditor } from "./RiskFieldEditor";
import { createBusinessId } from "@/lib/businessId";
import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useProjectLocal } from "./localState";
import {
  readRiskImage,
  type RiskImage,
  type RiskExtras,
} from "./RisksMedia";
import "./Risks.css";
import { RiskImages } from "./RiskImages";

type Risk = RouterOutputs["projectRisk"]["list"][number];
type Props = { projectId: number; canEdit: boolean };
type Level = "high" | "medium" | "low";
const levels: Record<Level, string> = {
  high: "高风险",
  medium: "中风险",
  low: "低风险",
};
function Photo({
  image,
  userId,
  projectId,
  riskId,
  onRemove,
  onView,
}: {
  image: RiskImage;
  userId: number;
  projectId: number;
  riskId: number;
  onRemove?: () => void;
  onView: (url: string) => void;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    readRiskImage(userId, projectId, riskId, image.id)
      .then(blob => {
        if (active && blob) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [userId, projectId, riskId, image.id]);
  return (
    <div className="fr-photo">
      <button
        aria-label={"放大 " + image.name}
        disabled={!url}
        onClick={() => onView(url)}
      >
        {url ? <img src={url} alt={image.name} /> : <small>图片不可用</small>}
      </button>
      {onRemove && (
        <button
          className="fr-cross"
          onClick={onRemove}
          aria-label={"删除图片 " + image.name}
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
}

export function FusionRisks({ projectId, canEdit }: Props) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const flags = trpc.project.featureFlags.useQuery();
  const detail = trpc.project.get.useQuery({ projectId });
  const query = trpc.projectRisk.list.useQuery({ projectId }, { staleTime: 0 });
  const people = trpc.projectRisk.people.useQuery({ projectId });
  const mutationOptions = { trpc: { context: { fusionProjectId: projectId } } };
  const create = trpc.projectRisk.create.useMutation(mutationOptions);
  const update = trpc.projectRisk.update.useMutation(mutationOptions);
  const [extras, setExtras] = useProjectLocal<RiskExtras>(
    projectId,
    "riskExtras",
    {}
  );
  const pendingCreate = useRef<Parameters<typeof create.mutateAsync>[0] | null>(null);
  const [hasPendingCreate, setHasPendingCreate] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createdId, setCreatedId] = useState<number>();
  const [view, setView] = useState<{ name: string; url: string } | null>(null);
  const lock = useRef(false);
  const [operationBusy, setOperationBusy] = useState(false);
  const notify = useNotify();
  const confirm = useConfirm();
  const editable =
    canEdit &&
    detail.data?.abilities.canEdit === true &&
    flags.data?.projectMemoryWrite === true;
  const manage = editable && detail.data?.abilities.canManage;
  const refresh = async () => {
    await Promise.all([
      utils.projectRisk.list.invalidate({ projectId }),
      utils.projectRisk.people.invalidate({ projectId }),
      utils.project.get.invalidate({ projectId }),
      utils.project.getOverview.invalidate({ projectId }),
      utils.project.list.invalidate(),
    ]);
  };
  async function saveField(risk: Risk, field: "description" | "likelihood", value: string, version: number, operationId: string) {
    await update.mutateAsync({ riskId: risk.id, expectedVersion: version, operationId,
      ...(field === "description" ? { description: value } : { likelihood: value as Level }) });
    await refresh().catch(() => undefined);
  }
  async function reloadField(riskId: number, field: "description" | "likelihood") {
    const rows = await utils.projectRisk.list.fetch({ projectId }, { staleTime: 0 });
    const risk = rows.find(row => row.id === riskId);
    if (!risk) throw new Error("风险已不存在");
    return { value: risk[field], version: risk.version };
  }
  async function addRisk() {
    await run(async () => {
      setCreateError("");
      try {
        if (!pendingCreate.current) {
          const defaults = await utils.projectRisk.createDefaults.fetch({ projectId }, { staleTime: 0 });
          pendingCreate.current = { projectId, ...defaults,
            operationId: createBusinessId(), description: "新风险", likelihood: "medium" };
        }
        setHasPendingCreate(true);
        const created = await create.mutateAsync(pendingCreate.current);
        pendingCreate.current = null; setHasPendingCreate(false);
        setCreatedId(created.id);
        notify.success("风险已新增");
        await refresh().catch(() => undefined);
      } catch (e) {
        const code = (e as { data?: { code?: string } }).data?.code;
        if (["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"].includes(code ?? "")) {
          pendingCreate.current = null; setHasPendingCreate(false);
        }
        setCreateError(e instanceof Error ? e.message : "新增结果未确认，请重试原提交");
        await refresh().catch(() => undefined);
      }
    });
  }
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setOperationBusy(true);
    try {
      await action();
    } catch (e) {
      notify.error("操作失败", e instanceof Error ? e.message : undefined);
    } finally {
      lock.current = false;
      setOperationBusy(false);
    }
  }
  const visible = (query.data ?? [])
    .filter(risk => !isBrowserProject(projectId) || !extras[risk.id]?.hidden)
    .sort((a, b) => a.id - b.id);
  const counts = riskCounts(visible);
  const busy =
    operationBusy || create.isPending || update.isPending;
  return (
    <section className="fr-panel" aria-labelledby="fusion-project-risk">
      <header>
        <h2 id="fusion-project-risk">项目风险 <small>未关闭 {counts.unclosed} · 已关闭 {counts.closed}</small></h2>
        {editable && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void addRisk()}
          >
            <Plus size={16} />
            {hasPendingCreate ? "重试新增风险" : "新增风险"}
          </Button>
        )}
      </header>
      {manage && !isBrowserProject(projectId) && <RiskDeletionCleanup projectId={projectId} />}
      {people.isError && <p role="alert">人员读取失败，<button onClick={() => void people.refetch()}>重新读取人员</button></p>}
      {createError && <p role="alert">{createError}</p>}
      {query.isError && <p role="alert">读取失败，已保留当前内容与草稿。<button onClick={() => void query.refetch()}>重新读取风险</button></p>}
      {query.isError && !query.data ? (
        <p role="alert">
          {query.error.message}{" "}
          <button onClick={() => void query.refetch()}>重试</button>
        </p>
      ) : query.isLoading ? (
        <p className="fr-empty">正在读取风险…</p>
      ) : visible.length === 0 ? (
        <p className="fr-empty">
          {editable ? "暂无风险，点击右上角新增风险。" : "暂无风险。"}
        </p>
      ) : (
        <>
          <div className="fr-grid fr-head" aria-hidden="true">
            {["风险", "成员", "程度", "状态", "应对", "图片"].map(t => (
              <span key={t}>{t}</span>
            ))}
          </div>
          {visible.map(risk => {
            const extra = extras[risk.id] ?? {};
            const canEditRisk = editable && (!!manage || risk.ownerUserId === user?.id);
            return (
              <article
                className="fr-row fr-grid"
                key={risk.id}
                aria-label={"风险卡片 " + risk.description}
              >
                <div data-field="风险">
                  <RiskFieldEditor label={"风险内容 " + risk.code}
                    editable={canEditRisk} initiallyEditing={risk.id === createdId}
                    value={risk.description} version={risk.version}
                    save={(value, version, id) => saveField(risk, "description", value, version, id)}
                    reload={() => reloadField(risk.id, "description")} />
                </div>
                <RiskPeople key={`${user?.id}:${projectId}:${risk.id}:${!!manage}`}
                  projectId={projectId} riskId={risk.id} code={risk.code}
                  roster={people.data?.risks.find(row => row.riskId === risk.id)}
                  eligible={people.data?.eligible ?? []} canManage={!!manage}
                  hasLegacySelection={!!extra.collaborators?.length} refresh={refresh} />
                <div data-field="程度">
                  <RiskFieldEditor label={"风险程度 " + risk.code}
                    editable={canEditRisk} value={risk.likelihood} version={risk.version} levels={levels}
                    save={(value, version, id) => saveField(risk, "likelihood", value, version, id)}
                    reload={() => reloadField(risk.id, "likelihood")} />
                </div>
                <RiskStatusMitigation projectId={projectId} risk={risk}
                  canManage={!!manage} canEdit={canEditRisk} refresh={refresh} />
                <div data-field="图片" className="min-w-0">
                  <RiskImages key={`${user?.id}:${risk.id}`} projectId={projectId} riskId={risk.id}
                    editable={editable && (!!manage || risk.ownerUserId === user?.id)} onChanged={() => void refresh()} />
                  {!!extra.images?.length && <div className="mt-2 space-y-1">
                    <p className="text-[11px] text-zinc-500">旧图片仅保存在本账号当前浏览器，尚未上传；请另存后手动上传。</p>
                    <div className="fr-images">
                      {user && extra.images.map(img => <Photo key={img.id} image={img}
                        riskId={risk.id} projectId={projectId} userId={user.id}
                        onView={url => setView({ url, name: img.name })} />)}
                    </div>
                  </div>}
                </div>
                {manage && !isBrowserProject(projectId) && <DeleteRiskButton projectId={projectId} risk={risk} onDeleted={refresh} />}
                {editable && isBrowserProject(projectId) && (
                  <button
                    className="fr-remove"
                    aria-label={"删除风险 " + risk.code}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        if (
                          !(await confirm({
                            title: "删除这条风险？",
                            description: risk.description,
                            confirmLabel: "删除风险",
                            tone: "danger",
                          }))
                        )
                          return;
                        setExtras(cur => ({
                          ...cur,
                          [risk.id]: { ...cur[risk.id], hidden: true },
                        }));

                      })
                    }
                  >
                    <X size={15} />
                  </button>
                )}
              </article>
            );
          })}
        </>
      )}
      <Dialog
        open={!!view}
        onOpenChange={open => {
          if (!open) setView(null);
        }}
      >
        <DialogContent className="fr-image-dialog">
          <DialogTitle>{view?.name}</DialogTitle>
          {view && (
            <img className="fr-image-full" src={view.url} alt={view.name} />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setView(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
