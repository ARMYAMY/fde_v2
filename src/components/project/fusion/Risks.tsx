import { RiskFieldEditor } from "./RiskFieldEditor";
import { createBusinessId } from "@/lib/businessId";
import { defaultRiskOwner } from "../../../../domain/project/riskEditing";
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
  dropRiskImage,
  readRiskImage,
  saveRiskImage,
  type RiskImage,
  type RiskExtras,
} from "./RisksMedia";
import "./Risks.css";

type Risk = RouterOutputs["projectRisk"]["list"][number];
type Person = RouterOutputs["project"]["get"]["members"][number];
type Props = { projectId: number; canEdit: boolean };
type Level = "high" | "medium" | "low";
type Status = "open" | "mitigating" | "closed";
const levels: Record<Level, string> = {
  high: "高风险",
  medium: "中风险",
  low: "低风险",
};
const statuses: Record<Status, string> = {
  open: "待处理",
  mitigating: "跟进中",
  closed: "已关闭",
};

function RiskText({
  label,
  value,
  editable,
  required,
  initiallyEditing,
  save,
}: {
  label: string;
  value: string;
  editable: boolean;
  required?: boolean;
  initiallyEditing?: boolean;
  save: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(
    initiallyEditing ? value : null
  );
  const [saving, setSaving] = useState(false);
  const notify = useNotify();
  function fit(element: HTMLTextAreaElement) {
    element.style.height = "auto";
    element.style.height = element.scrollHeight + "px";
  }
  async function commit() {
    if (draft === null || saving) return;
    const next = draft.trim();
    if (required && !next) {
      notify.error("风险内容不能为空，已保留原内容");
      setDraft(null);
      return;
    }
    if (next !== value) {
      setSaving(true);
      try {
        await save(next);
      } catch (error) {
        notify.error(
          "保存失败",
          error instanceof Error ? error.message : undefined
        );
        return;
      } finally {
        setSaving(false);
      }
    }
    setDraft(null);
  }
  if (!editable) return <span className="fr-text">{value || "—"}</span>;
  if (draft === null)
    return (
      <button
        className={"fr-text" + (value ? "" : " is-empty")}
        aria-label={label}
        onClick={() => setDraft(value)}
      >
        {value || "点击填写应对"}
      </button>
    );
  return (
    <textarea
      autoFocus
      onFocus={e => {
        fit(e.currentTarget);
        if (initiallyEditing) e.currentTarget.select();
      }}
      rows={1}
      aria-label={label}
      value={draft}
      maxLength={5000}
      disabled={saving}
      onChange={e => {
        setDraft(e.target.value);
        fit(e.currentTarget);
      }}
      onBlur={() => void commit()}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function RiskChoice<T extends string>({
  label,
  value,
  options,
  editable,
  onChange,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  editable: boolean;
  onChange: (value: T) => void;
}) {
  const [editing, setEditing] = useState(false);
  const badge = <span className={"fr-pill fr-" + value}>{options[value]}</span>;
  if (!editable) return badge;
  if (!editing)
    return (
      <button
        className="fr-choice"
        aria-label={"编辑" + label}
        onClick={() => setEditing(true)}
      >
        {badge}
      </button>
    );
  return (
    <select
      className="fr-select"
      aria-label={label}
      value={value}
      autoFocus
      onBlur={() => setEditing(false)}
      onKeyDown={e => {
        if (e.key === "Escape") setEditing(false);
      }}
      onChange={e => {
        onChange(e.target.value as T);
        setEditing(false);
      }}
    >
      {Object.keys(options).map(key => (
        <option key={key} value={key}>
          {options[key as T]}
        </option>
      ))}
    </select>
  );
}

function RiskMembers({
  risk,
  members,
  others,
  canEdit,
  busy,
  changeOwner,
  changeOthers,
}: {
  risk: Risk;
  members: Person[];
  others: number[];
  canEdit: boolean;
  busy: boolean;
  changeOwner: (id: number) => void;
  changeOthers: (ids: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const cell = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!cell.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const name = (id: number | null) => {
    const m = members.find(p => p.userId === id);
    return m?.displayName || m?.username || (id ? "原项目成员" : "待指定");
  };
  const collaborators = others.filter(id => id !== risk.ownerUserId);
  const content = (
    <>
      <span>
        {name(risk.ownerUserId)}
        <small>主负责人</small>
      </span>
      {collaborators.length > 0 && (
        <span>
          {collaborators.map(name).join("、")}
          <small>协作</small>
        </span>
      )}
    </>
  );
  return (
    <div
      data-field="成员"
      ref={cell}
      onBlur={e => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          setOpen(false);
      }}
    >
      {canEdit ? (
        <button
          ref={trigger}
          className="fr-members"
          aria-label={"编辑风险成员 " + risk.code}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {content}
        </button>
      ) : (
        <div className="fr-members">{content}</div>
      )}
      {open && canEdit && (
        <div role="dialog" aria-label="选择风险成员" className="fr-popover">
          <label>
            主负责人
            <select
              className="fr-select"
              autoFocus
              aria-label={"风险主负责人 " + risk.code}
              value={risk.ownerUserId ?? ""}
              disabled={busy}
              onChange={e => changeOwner(Number(e.target.value))}
            >
              {!risk.ownerUserId && (
                <option value="" disabled>
                  请选择负责人
                </option>
              )}
              {members.map(p => (
                <option key={p.userId} value={p.userId}>
                  {name(p.userId)}
                </option>
              ))}
            </select>
          </label>
          <span>协作人</span>
          <div>
            {members
              .filter(p => p.userId !== risk.ownerUserId)
              .map(p => (
                <label key={p.userId}>
                  <input
                    type="checkbox"
                    disabled={busy}
                    aria-label={"风险协作人 " + name(p.userId)}
                    checked={collaborators.includes(p.userId)}
                    onChange={e =>
                      changeOthers(
                        e.target.checked
                          ? [...collaborators, p.userId]
                          : collaborators.filter(id => id !== p.userId)
                      )
                    }
                  />
                  {name(p.userId)}
                </label>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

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
  const query = trpc.projectRisk.list.useQuery({ projectId });
  const mutationOptions = { trpc: { context: { fusionProjectId: projectId } } };
  const create = trpc.projectRisk.create.useMutation(mutationOptions);
  const update = trpc.projectRisk.update.useMutation(mutationOptions);
  const changeStatus =
    trpc.projectRisk.changeStatus.useMutation(mutationOptions);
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
  const [mediaBusy, setMediaBusy] = useState(false);
  const lock = useRef(false);
  const notify = useNotify();
  const confirm = useConfirm();
  const editable =
    canEdit &&
    detail.data?.abilities.canEdit === true &&
    flags.data?.projectMemoryWrite === true;
  const manage = editable && detail.data?.abilities.canManage;
  const members = detail.data?.members ?? [];
  const refresh = async () => {
    await Promise.all([
      utils.projectRisk.list.invalidate({ projectId }),
      utils.project.get.invalidate({ projectId }),
      utils.project.getOverview.invalidate({ projectId }),
    ]);
  };
  async function editRisk(
    risk: Risk,
    fields: {
      description?: string;
      mitigation?: string;
      likelihood?: Level;
      ownerUserId?: number | null;
    }
  ) {
    try {
      await update.mutateAsync({
        riskId: risk.id,
        expectedVersion: risk.version,
        ...fields,
      });
    } finally {
      await refresh();
    }
  }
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
        pendingCreate.current ??= { projectId,
          expectedProjectVersion: detail.data!.project.version,
          operationId: createBusinessId(), description: "新风险", likelihood: "medium",
          ownerUserId: defaultRiskOwner(user!.id, detail.data!.project.ownerUserId, members) };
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
    try {
      await action();
    } catch (e) {
      notify.error("操作失败", e instanceof Error ? e.message : undefined);
    } finally {
      lock.current = false;
    }
  }
  async function addImages(riskId: number, files: File[]) {
    if (!user || !files.length) return;
    if (
      files.some(
        file =>
          !file.type.startsWith("image/") &&
          !/\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(file.name)
      )
    )
      throw new Error("请选择图片文件。");
    setMediaBusy(true);
    const stored: RiskImage[] = [];
    try {
      for (const file of files) {
        const url = URL.createObjectURL(file);
        try {
          const image = new Image();
          image.src = url;
          await image.decode();
          if (!image.naturalWidth || !image.naturalHeight) throw Error();
        } catch {
          throw new Error("图片无法打开，请选择浏览器支持的图片格式。");
        } finally {
          URL.revokeObjectURL(url);
        }
        const image = { id: crypto.randomUUID(), name: file.name };
        await saveRiskImage([user.id, projectId, riskId, image.id], file);
        stored.push(image);
      }
      setExtras(current => {
        if (current[riskId]?.hidden) throw new Error("风险已移除");
        return {
          ...current,
          [riskId]: {
            ...current[riskId],
            images: [...(current[riskId]?.images ?? []), ...stored],
          },
        };
      });
    } catch (error) {
      await Promise.all(
        stored.map(image =>
          dropRiskImage([user.id, projectId, riskId, image.id])
        )
      );
      throw error;
    } finally {
      setMediaBusy(false);
    }
  }
  const visible = (query.data ?? [])
    .filter(risk => !extras[risk.id]?.hidden)
    .sort((a, b) => a.id - b.id);
  const busy =
    create.isPending || update.isPending || changeStatus.isPending || mediaBusy;
  return (
    <section className="fr-panel" aria-labelledby="fusion-project-risk">
      <header>
        <h2 id="fusion-project-risk">项目风险</h2>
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
      {createError && <p role="alert">{createError}</p>}
      {query.isError ? (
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
                <RiskMembers
                  risk={risk}
                  members={members}
                  others={extra.collaborators ?? []}
                  canEdit={editable}
                  busy={busy}
                  changeOwner={id =>
                    void run(async () => {
                      await editRisk(risk, { ownerUserId: id });
                      setExtras(current => ({
                        ...current,
                        [risk.id]: {
                          ...current[risk.id],
                          collaborators: (
                            current[risk.id]?.collaborators ?? []
                          ).filter(member => member !== id),
                        },
                      }));
                    })
                  }
                  changeOthers={ids =>
                    void run(async () => {
                      setExtras(current => ({
                        ...current,
                        [risk.id]: { ...current[risk.id], collaborators: ids },
                      }));
                    })
                  }
                />
                <div data-field="程度">
                  <RiskFieldEditor label={"风险程度 " + risk.code}
                    editable={canEditRisk} value={risk.likelihood} version={risk.version} levels={levels}
                    save={(value, version, id) => saveField(risk, "likelihood", value, version, id)}
                    reload={() => reloadField(risk.id, "likelihood")} />
                </div>
                <div data-field="状态">
                  <RiskChoice
                    label={"风险状态 " + risk.code}
                    value={risk.status as Status}
                    options={statuses}
                    editable={!!manage && !busy}
                    onChange={status => {
                      if (status === "closed" && !risk.mitigation?.trim()) {
                        notify.error("关闭风险前请填写应对措施");
                        return;
                      }
                      void run(async () => {
                        try {
                          await changeStatus.mutateAsync({
                            riskId: risk.id,
                            expectedVersion: risk.version,
                            status,
                          });
                        } finally {
                          await refresh();
                        }
                      });
                    }}
                  />
                </div>
                <div data-field="应对">
                  <RiskText
                    editable={editable}
                    label={"风险应对 " + risk.code}
                    value={risk.mitigation ?? ""}
                    save={mitigation => editRisk(risk, { mitigation })}
                  />
                </div>
                <div data-field="图片" className="fr-images">
                  {!editable && !extra.images?.length && (
                    <span className="fr-no-images">—</span>
                  )}
                  {user &&
                    extra.images?.map(img => (
                      <Photo
                        key={img.id}
                        image={img}
                        riskId={risk.id}
                        projectId={projectId}
                        userId={user.id}
                        onView={url => setView({ url, name: img.name })}
                        onRemove={
                          editable
                            ? () =>
                                void run(async () => {
                                  if (
                                    !(await confirm({
                                      title: "删除这张风险图片？",
                                      description: img.name,
                                      confirmLabel: "删除图片",
                                      tone: "danger",
                                    }))
                                  )
                                    return;
                                  setExtras(cur => ({
                                    ...cur,
                                    [risk.id]: {
                                      ...cur[risk.id],
                                      images: cur[risk.id]?.images?.filter(
                                        i => i.id !== img.id
                                      ),
                                    },
                                  }));
                                  await dropRiskImage([
                                    user.id,
                                    projectId,
                                    risk.id,
                                    img.id,
                                  ]);
                                })
                            : undefined
                        }
                      />
                    ))}
                  {editable && user && (
                    <label className="fr-add" title="添加图片">
                      <Plus size={21} />
                      <input
                        aria-label={"添加风险图片 " + risk.code}
                        type="file"
                        accept="image/*"
                        multiple
                        disabled={busy}
                        onChange={e => {
                          const files = Array.from(e.target.files ?? []);
                          e.target.value = "";
                          void run(() => addImages(risk.id, files));
                        }}
                      />
                    </label>
                  )}
                </div>
                {editable && (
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
                          [risk.id]: { hidden: true },
                        }));
                        if (user)
                          await Promise.all(
                            (extra.images ?? []).map(i =>
                              dropRiskImage([user.id, projectId, risk.id, i.id])
                            )
                          );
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
