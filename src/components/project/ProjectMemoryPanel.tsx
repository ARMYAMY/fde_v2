import { useMemo, useState } from "react";
import { Download, FileText, Link2, Loader2, Plus, Upload } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";

type Props = {
  projectId: number;
  projectVersion: number;
  canEdit: boolean;
  canManage: boolean;
  mode: "timeline" | "facts" | "sources";
  onChanged: () => Promise<void>;
};
const statusText: Record<string, string> = {
  proposed: "草稿",
  confirmed: "已确认",
  in_progress: "进行中",
  delivered: "已交付",
  rejected: "已拒绝",
  superseded: "已替代",
  cancelled: "已取消",
};
const sourceText: Record<string, string> = {
  meeting: "会议",
  note: "手工笔记",
  email_summary: "邮件摘要",
  external_link: "外部链接",
  file: "文件",
  test_report: "测试报告",
  other: "其他",
};
const toLocalInput = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function ProjectMemoryPanel(props: Props) {
  if (props.mode === "timeline") return <Timeline {...props} />;
  if (props.mode === "facts") return <Facts {...props} />;
  return <Sources {...props} />;
}

function Timeline({ projectId }: Props) {
  const [type, setType] = useState("");
  const timeline = trpc.projectMemory.timeline.useQuery(
    { projectId, eventTypes: type ? [type] : undefined, limit: 50 },
    { retry: false }
  );
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>项目时间线</CardTitle>
        <select
          className="h-9 rounded-md border bg-white px-3 text-sm"
          value={type}
          onChange={e => setType(e.target.value)}
        >
          <option value="">全部事件</option>
          <option value="source">资料</option>
          <option value="requirement">需求</option>
          <option value="decision">决策</option>
          <option value="project_state">项目状态</option>
        </select>
      </CardHeader>
      <CardContent>
        {timeline.isLoading ? (
          <Loader2 className="mx-auto animate-spin" />
        ) : !timeline.data?.items.length ? (
          <Empty text="还没有时间线事件。添加第一份资料后，这里会自动记录全过程。" />
        ) : (
          <div className="space-y-1">
            {timeline.data.items.map(item => (
              <div
                key={item.id}
                className="relative border-l-2 border-blue-100 py-3 pl-5"
              >
                <span className="absolute -left-[5px] top-5 h-2 w-2 rounded-full bg-blue-500" />
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium text-slate-900">{item.title}</p>
                  <Badge variant="outline">{item.eventType}</Badge>
                </div>
                {item.summary && (
                  <p className="mt-1 text-sm text-slate-600">{item.summary}</p>
                )}
                <p className="mt-1 text-xs text-slate-400">
                  {new Date(item.occurredAt).toLocaleString("zh-CN")}
                </p>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Sources({ projectId, projectVersion, canEdit, onChanged }: Props) {
  const utils = trpc.useUtils();
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { retry: false }
  );
  const usage = trpc.projectMemory.storageUsage.useQuery(
    { projectId },
    { retry: false }
  );
  const [kind, setKind] = useState<"text" | "link" | "file">("text");
  const [form, setForm] = useState({
    title: "",
    summary: "",
    content: "",
    url: "",
    occurredAt: toLocalInput(),
    sourceType: "meeting",
  });
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    await Promise.all([
      utils.projectMemory.listSources.invalidate({ projectId }),
      utils.projectMemory.storageUsage.invalidate({ projectId }),
      utils.projectMemory.timeline.invalidate(),
      onChanged(),
    ]);
  };
  const createText = trpc.projectMemory.createTextSource.useMutation({
    onSuccess: async () => {
      setForm(v => ({ ...v, title: "", summary: "", content: "" }));
      await refresh();
    },
  });
  const createLink = trpc.projectMemory.createLinkSource.useMutation({
    onSuccess: async () => {
      setForm(v => ({ ...v, title: "", summary: "", url: "" }));
      await refresh();
    },
  });
  const submit = async () => {
    setError("");
    try {
      if (kind === "text")
        await createText.mutateAsync({
          projectId,
          title: form.title,
          summary: form.summary || null,
          contentText: form.content,
          occurredAt: new Date(form.occurredAt),
          sourceType: form.sourceType as
            "meeting" | "note" | "email_summary" | "test_report" | "other",
          expectedProjectVersion: projectVersion,
        });
      if (kind === "link")
        await createLink.mutateAsync({
          projectId,
          title: form.title,
          summary: form.summary || null,
          externalUrl: form.url,
          occurredAt: new Date(form.occurredAt),
          sourceType: "external_link",
          expectedProjectVersion: projectVersion,
        });
      if (kind === "file") {
        if (!file) throw new Error("请选择文件");
        setUploading(true);
        const body = new FormData();
        body.append("file", file);
        body.append("projectId", String(projectId));
        body.append("expectedProjectVersion", String(projectVersion));
        body.append("title", form.title);
        body.append("summary", form.summary);
        body.append("occurredAt", new Date(form.occurredAt).toISOString());
        const token = localStorage.getItem("ai_fde_token");
        const response = await fetch("/api/project-files/upload", {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "上传失败");
        setFile(null);
        setForm(v => ({ ...v, title: "", summary: "" }));
        await refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setUploading(false);
    }
  };
  const download = async (id: number, name: string) => {
    const token = localStorage.getItem("ai_fde_token");
    const response = await fetch(`/api/project-files/${id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      const result = await response.json();
      setError(result.error || "下载失败");
      return;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };
  const busy = createText.isPending || createLink.isPending || uploading;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>会议与资料</CardTitle>
        </CardHeader>
        <CardContent>
          {!sources.data?.items.length ? (
            <Empty text="还没有项目资料。项目成员可以添加第一份会议纪要、链接或文件。" />
          ) : (
            <div className="space-y-3">
              {sources.data.items.map(item => (
                <div key={item.id} className="rounded-lg border p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-medium">{item.title}</p>
                        <Badge variant="secondary">
                          {sourceText[item.sourceType] ?? item.sourceType}
                        </Badge>
                      </div>
                      <p className="mt-1 text-sm text-slate-600">
                        {item.summary || "未填写摘要"}
                      </p>
                      <p className="mt-2 text-xs text-slate-400">
                        发生于{" "}
                        {new Date(item.occurredAt).toLocaleString("zh-CN")}
                        {item.fileSize
                          ? ` · ${(item.fileSize / 1024 / 1024).toFixed(2)}MB`
                          : ""}
                      </p>
                    </div>
                    {sources.data.canReadRaw && item.storageKey && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          download(item.id, item.originalFileName || item.title)
                        }
                      >
                        <Download />
                        下载
                      </Button>
                    )}
                  </div>
                  {sources.data.canReadRaw && item.contentText && (
                    <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">
                      {item.contentText}
                    </pre>
                  )}
                  {sources.data.canReadRaw && item.externalUrl && (
                    <a
                      className="mt-3 inline-flex items-center gap-1 text-sm text-blue-600"
                      href={item.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Link2 className="h-4 w-4" />
                      打开外部资料
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      <Card className="h-fit">
        <CardHeader>
          <CardTitle>添加资料</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!canEdit ? (
            <p className="text-sm text-slate-500">
              你可以查看摘要；原文和新增资料仅对项目成员开放。
            </p>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                {(["text", "link", "file"] as const).map(value => (
                  <Button
                    key={value}
                    variant={kind === value ? "default" : "ghost"}
                    size="sm"
                    onClick={() => setKind(value)}
                  >
                    {value === "text"
                      ? "文本"
                      : value === "link"
                        ? "链接"
                        : "文件"}
                  </Button>
                ))}
              </div>
              <Input
                placeholder="资料标题"
                value={form.title}
                onChange={e => setForm(v => ({ ...v, title: e.target.value }))}
              />
              <Textarea
                placeholder="人工摘要（建议填写）"
                value={form.summary}
                onChange={e =>
                  setForm(v => ({ ...v, summary: e.target.value }))
                }
              />
              <label className="block text-xs text-slate-500">
                发生时间
                <Input
                  type="datetime-local"
                  className="mt-1"
                  value={form.occurredAt}
                  onChange={e =>
                    setForm(v => ({ ...v, occurredAt: e.target.value }))
                  }
                />
              </label>
              {kind === "text" && (
                <>
                  <select
                    className="h-10 w-full rounded-md border bg-white px-3 text-sm"
                    value={form.sourceType}
                    onChange={e =>
                      setForm(v => ({ ...v, sourceType: e.target.value }))
                    }
                  >
                    <option value="meeting">会议文本</option>
                    <option value="note">手工笔记</option>
                    <option value="email_summary">邮件摘要</option>
                    <option value="test_report">测试报告</option>
                    <option value="other">其他</option>
                  </select>
                  <Textarea
                    className="min-h-40"
                    placeholder="粘贴正文"
                    value={form.content}
                    onChange={e =>
                      setForm(v => ({ ...v, content: e.target.value }))
                    }
                  />
                </>
              )}
              {kind === "link" && (
                <Input
                  placeholder="https://..."
                  value={form.url}
                  onChange={e => setForm(v => ({ ...v, url: e.target.value }))}
                />
              )}{" "}
              {kind === "file" && (
                <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-5 text-sm text-slate-500">
                  <Upload />
                  <span>
                    {file ? file.name : "选择 PDF、Office 或图片（≤10MB）"}
                  </span>
                  <input
                    className="hidden"
                    type="file"
                    accept=".pdf,.docx,.xlsx,.xls,.png,.jpg,.jpeg,.webp"
                    onChange={e => setFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              )}
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button
                className="w-full"
                disabled={
                  busy ||
                  !form.title.trim() ||
                  (kind === "text" && !form.content.trim()) ||
                  (kind === "link" && !form.url.trim()) ||
                  (kind === "file" && !file)
                }
                onClick={submit}
              >
                {busy ? <Loader2 className="animate-spin" /> : <Plus />}保存资料
              </Button>
              <p className="text-xs text-slate-400">
                文件用量：
                {((usage.data?.usedBytes ?? 0) / 1024 / 1024).toFixed(1)}MB /
                200MB。本阶段只保存原件和人工摘要，不自动解析。
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Facts({
  projectId,
  projectVersion,
  canEdit,
  canManage,
  onChanged,
}: Props) {
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<"requirements" | "decisions">("requirements");
  const requirements = trpc.requirement.list.useQuery(
    { projectId },
    { retry: false }
  );
  const decisions = trpc.decision.list.useQuery(
    { projectId },
    { retry: false }
  );
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { retry: false }
  );
  const [req, setReq] = useState({
    title: "",
    customerStatement: "",
    businessValue: "",
    priority: "medium",
  });
  const [dec, setDec] = useState({
    title: "",
    background: "",
    problem: "",
    finalChoice: "",
    rationale: "",
  });
  const [error, setError] = useState("");
  const refresh = async () => {
    await Promise.all([
      utils.requirement.list.invalidate({ projectId }),
      utils.decision.list.invalidate({ projectId }),
      utils.projectMemory.timeline.invalidate(),
      onChanged(),
    ]);
  };
  const createReq = trpc.requirement.create.useMutation({
    onSuccess: async () => {
      setReq({
        title: "",
        customerStatement: "",
        businessValue: "",
        priority: "medium",
      });
      await refresh();
    },
  });
  const confirmReq = trpc.requirement.confirm.useMutation({
    onSuccess: refresh,
  });
  const statusReq = trpc.requirement.changeStatus.useMutation({
    onSuccess: refresh,
  });
  const updateReq = trpc.requirement.update.useMutation({ onSuccess: refresh });
  const linkReq = trpc.requirement.linkSource.useMutation({
    onSuccess: refresh,
  });
  const createDec = trpc.decision.create.useMutation({
    onSuccess: async () => {
      setDec({
        title: "",
        background: "",
        problem: "",
        finalChoice: "",
        rationale: "",
      });
      await refresh();
    },
  });
  const confirmDec = trpc.decision.confirm.useMutation({ onSuccess: refresh });
  const cancelDec = trpc.decision.cancel.useMutation({ onSuccess: refresh });
  const updateDec = trpc.decision.update.useMutation({ onSuccess: refresh });
  const supersedeDec = trpc.decision.supersede.useMutation({
    onSuccess: refresh,
  });
  const linkDec = trpc.decision.linkSource.useMutation({ onSuccess: refresh });
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    }
  };
  const sourceOptions = useMemo(
    () => sources.data?.items ?? [],
    [sources.data]
  );
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg bg-slate-100 p-1">
        <Button
          size="sm"
          variant={tab === "requirements" ? "default" : "ghost"}
          onClick={() => setTab("requirements")}
        >
          需求
        </Button>
        <Button
          size="sm"
          variant={tab === "decisions" ? "default" : "ghost"}
          onClick={() => setTab("decisions")}
        >
          决策
        </Button>
      </div>
      {error && (
        <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {tab === "requirements" ? (
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <Card>
            <CardHeader>
              <CardTitle>正式需求与草稿</CardTitle>
            </CardHeader>
            <CardContent>
              {!requirements.data?.length ? (
                <Empty text="还没有需求。项目成员可以创建第一条需求草稿。" />
              ) : (
                <div className="space-y-3">
                  {requirements.data.map(item => (
                    <div key={item.id} className="rounded-lg border p-4">
                      <div className="flex items-center gap-2">
                        <strong>
                          {item.code} · {item.title}
                        </strong>
                        <Badge variant="outline">
                          {statusText[item.status] ?? item.status}
                        </Badge>
                        <Badge variant="secondary">{item.priority}</Badge>
                      </div>
                      {item.customerStatement && (
                        <p className="mt-2 text-sm text-slate-600">
                          客户原话：{item.customerStatement}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {canEdit &&
                          item.status === "proposed" &&
                          sourceOptions.length > 0 && (
                            <select
                              className="h-8 rounded border px-2 text-xs"
                              defaultValue=""
                              onChange={e => {
                                if (e.target.value)
                                  run(() =>
                                    linkReq.mutateAsync({
                                      requirementId: item.id,
                                      sourceDocumentId: Number(e.target.value),
                                      expectedProjectVersion: projectVersion,
                                    })
                                  );
                              }}
                            >
                              <option value="">关联来源资料…</option>
                              {sourceOptions.map(s => (
                                <option key={s.id} value={s.id}>
                                  {s.title}
                                </option>
                              ))}
                            </select>
                          )}
                        {canManage && item.status === "proposed" && (
                          <Button
                            size="sm"
                            onClick={() => {
                              const note =
                                window.prompt(
                                  "若尚未关联来源资料，请填写人工确认说明；已关联可留空。"
                                ) ?? "";
                              run(() =>
                                confirmReq.mutateAsync({
                                  requirementId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  confirmationNote: note || null,
                                })
                              );
                            }}
                          >
                            确认需求
                          </Button>
                        )}
                        {canManage && item.status === "confirmed" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              run(() =>
                                statusReq.mutateAsync({
                                  requirementId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  status: "in_progress",
                                })
                              )
                            }
                          >
                            开始处理
                          </Button>
                        )}
                        {canManage && item.status === "in_progress" && (
                          <Button
                            size="sm"
                            onClick={() =>
                              run(() =>
                                statusReq.mutateAsync({
                                  requirementId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  status: "delivered",
                                })
                              )
                            }
                          >
                            标记已交付
                          </Button>
                        )}
                        {((canEdit && item.status === "proposed") ||
                          (canManage && item.status !== "proposed")) &&
                          !["delivered", "rejected"].includes(item.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const title = window.prompt(
                                  "修改需求标题",
                                  item.title
                                );
                                if (!title?.trim()) return;
                                const reason =
                                  item.status === "proposed"
                                    ? undefined
                                    : window.prompt("请填写本次需求变更原因") ||
                                      undefined;
                                if (item.status !== "proposed" && !reason)
                                  return;
                                run(() =>
                                  updateReq.mutateAsync({
                                    requirementId: item.id,
                                    expectedVersion: item.version,
                                    expectedProjectVersion: projectVersion,
                                    title,
                                    changeReason: reason,
                                  })
                                );
                              }}
                            >
                              编辑
                            </Button>
                          )}
                        {canManage &&
                          ["proposed", "confirmed"].includes(item.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const reason = window.prompt("请填写拒绝原因");
                                if (reason)
                                  run(() =>
                                    statusReq.mutateAsync({
                                      requirementId: item.id,
                                      expectedVersion: item.version,
                                      expectedProjectVersion: projectVersion,
                                      status: "rejected",
                                      reason,
                                    })
                                  );
                              }}
                            >
                              拒绝
                            </Button>
                          )}
                      </div>
                      <RequirementDetails requirementId={item.id} />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="h-fit">
            <CardHeader>
              <CardTitle>创建需求草稿</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {!canEdit ? (
                <p className="text-sm text-slate-500">
                  仅项目成员可以创建草稿。
                </p>
              ) : (
                <>
                  <Input
                    placeholder="需求标题"
                    value={req.title}
                    onChange={e =>
                      setReq(v => ({ ...v, title: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="客户原始表述"
                    value={req.customerStatement}
                    onChange={e =>
                      setReq(v => ({ ...v, customerStatement: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="业务价值"
                    value={req.businessValue}
                    onChange={e =>
                      setReq(v => ({ ...v, businessValue: e.target.value }))
                    }
                  />
                  <select
                    className="h-10 w-full rounded-md border bg-white px-3"
                    value={req.priority}
                    onChange={e =>
                      setReq(v => ({ ...v, priority: e.target.value }))
                    }
                  >
                    <option value="high">高优先级</option>
                    <option value="medium">中优先级</option>
                    <option value="low">低优先级</option>
                  </select>
                  <Button
                    className="w-full"
                    disabled={!req.title.trim() || createReq.isPending}
                    onClick={() =>
                      run(() =>
                        createReq.mutateAsync({
                          projectId,
                          expectedProjectVersion: projectVersion,
                          title: req.title,
                          customerStatement: req.customerStatement || null,
                          businessValue: req.businessValue || null,
                          priority: req.priority as "high" | "medium" | "low",
                          ownerUserId: null,
                        })
                      )
                    }
                  >
                    <Plus />
                    创建草稿
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <Card>
            <CardHeader>
              <CardTitle>决策记录</CardTitle>
            </CardHeader>
            <CardContent>
              {!decisions.data?.length ? (
                <Empty text="还没有决策。记录候选方案和选择依据，才能保留“为什么”。" />
              ) : (
                <div className="space-y-3">
                  {decisions.data.map(item => (
                    <div key={item.id} className="rounded-lg border p-4">
                      <div className="flex items-center gap-2">
                        <strong>
                          {item.code} · {item.title}
                        </strong>
                        <Badge variant="outline">
                          {statusText[item.status] ?? item.status}
                        </Badge>
                      </div>
                      {item.finalChoice && (
                        <p className="mt-2 text-sm">
                          <span className="text-slate-500">最终方案：</span>
                          {item.finalChoice}
                        </p>
                      )}
                      {item.rationale && (
                        <p className="mt-1 text-sm">
                          <span className="text-slate-500">依据：</span>
                          {item.rationale}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {canEdit &&
                          item.status === "proposed" &&
                          sourceOptions.length > 0 && (
                            <select
                              className="h-8 rounded border px-2 text-xs"
                              defaultValue=""
                              onChange={e => {
                                if (e.target.value)
                                  run(() =>
                                    linkDec.mutateAsync({
                                      decisionId: item.id,
                                      sourceDocumentId: Number(e.target.value),
                                      expectedProjectVersion: projectVersion,
                                    })
                                  );
                              }}
                            >
                              <option value="">关联来源资料…</option>
                              {sourceOptions.map(s => (
                                <option key={s.id} value={s.id}>
                                  {s.title}
                                </option>
                              ))}
                            </select>
                          )}
                        {canManage && item.status === "proposed" && (
                          <Button
                            size="sm"
                            onClick={() => {
                              const note =
                                window.prompt(
                                  "若尚未关联来源资料，请填写人工确认说明；已关联可留空。"
                                ) ?? "";
                              run(() =>
                                confirmDec.mutateAsync({
                                  decisionId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  confirmationNote: note || null,
                                })
                              );
                            }}
                          >
                            确认决策
                          </Button>
                        )}
                        {canEdit && item.status === "proposed" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const title = window.prompt(
                                "修改决策标题",
                                item.title
                              );
                              if (!title?.trim()) return;
                              const finalChoice =
                                window.prompt(
                                  "最终方案",
                                  item.finalChoice ?? ""
                                ) ?? item.finalChoice;
                              const rationale =
                                window.prompt(
                                  "决策依据",
                                  item.rationale ?? ""
                                ) ?? item.rationale;
                              run(() =>
                                updateDec.mutateAsync({
                                  decisionId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  title,
                                  finalChoice,
                                  rationale,
                                })
                              );
                            }}
                          >
                            编辑草稿
                          </Button>
                        )}
                        {canManage &&
                          item.status === "confirmed" &&
                          decisions.data.some(
                            candidate =>
                              candidate.id !== item.id &&
                              candidate.status === "confirmed"
                          ) && (
                            <select
                              className="h-8 rounded border px-2 text-xs"
                              defaultValue=""
                              onChange={e => {
                                const replacement = decisions.data.find(
                                  candidate =>
                                    candidate.id === Number(e.target.value)
                                );
                                if (!replacement) return;
                                const reason = window.prompt("请填写替代原因");
                                if (!reason) return;
                                run(() =>
                                  supersedeDec.mutateAsync({
                                    decisionId: item.id,
                                    replacementDecisionId: replacement.id,
                                    expectedVersion: item.version,
                                    replacementExpectedVersion:
                                      replacement.version,
                                    expectedProjectVersion: projectVersion,
                                    reason,
                                  })
                                );
                              }}
                            >
                              <option value="">标记为被另一决策替代…</option>
                              {decisions.data
                                .filter(
                                  candidate =>
                                    candidate.id !== item.id &&
                                    candidate.status === "confirmed"
                                )
                                .map(candidate => (
                                  <option
                                    key={candidate.id}
                                    value={candidate.id}
                                  >
                                    {candidate.code} · {candidate.title}
                                  </option>
                                ))}
                            </select>
                          )}
                        {canManage &&
                          ["proposed", "confirmed"].includes(item.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const reason = window.prompt("请填写取消原因");
                                if (reason)
                                  run(() =>
                                    cancelDec.mutateAsync({
                                      decisionId: item.id,
                                      expectedVersion: item.version,
                                      expectedProjectVersion: projectVersion,
                                      reason,
                                    })
                                  );
                              }}
                            >
                              取消
                            </Button>
                          )}
                      </div>
                      {item.supersededByDecisionId && (
                        <p className="mt-3 rounded bg-amber-50 p-2 text-xs text-amber-700">
                          已被{" "}
                          {decisions.data.find(
                            candidate =>
                              candidate.id === item.supersededByDecisionId
                          )?.code ??
                            `决策 #${item.supersededByDecisionId}`}{" "}
                          替代；原记录继续保留。
                        </p>
                      )}
                      <DecisionDetails
                        decisionId={item.id}
                        decisionVersion={item.version}
                        projectVersion={projectVersion}
                        canEdit={canEdit && item.status === "proposed"}
                        onChanged={refresh}
                        run={run}
                      />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="h-fit">
            <CardHeader>
              <CardTitle>创建决策草稿</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {!canEdit ? (
                <p className="text-sm text-slate-500">
                  仅项目成员可以创建草稿。
                </p>
              ) : (
                <>
                  <Input
                    placeholder="决策标题"
                    value={dec.title}
                    onChange={e =>
                      setDec(v => ({ ...v, title: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="背景"
                    value={dec.background}
                    onChange={e =>
                      setDec(v => ({ ...v, background: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="要解决的问题"
                    value={dec.problem}
                    onChange={e =>
                      setDec(v => ({ ...v, problem: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="最终方案（确认前必填）"
                    value={dec.finalChoice}
                    onChange={e =>
                      setDec(v => ({ ...v, finalChoice: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="决策依据（确认前必填）"
                    value={dec.rationale}
                    onChange={e =>
                      setDec(v => ({ ...v, rationale: e.target.value }))
                    }
                  />
                  <Button
                    className="w-full"
                    disabled={!dec.title.trim() || createDec.isPending}
                    onClick={() =>
                      run(() =>
                        createDec.mutateAsync({
                          projectId,
                          expectedProjectVersion: projectVersion,
                          title: dec.title,
                          background: dec.background || null,
                          problem: dec.problem || null,
                          finalChoice: dec.finalChoice || null,
                          rationale: dec.rationale || null,
                        })
                      )
                    }
                  >
                    <Plus />
                    创建草稿
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function RequirementDetails({ requirementId }: { requirementId: number }) {
  const [open, setOpen] = useState(false);
  const detail = trpc.requirement.get.useQuery(
    { requirementId },
    { enabled: open, retry: false }
  );
  const history = trpc.requirement.history.useQuery(
    { requirementId },
    { enabled: open, retry: false }
  );
  return (
    <div className="mt-3 border-t pt-2">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setOpen(value => !value)}
      >
        {open ? "收起证据与修订" : "查看证据与修订"}
      </Button>
      {open && (
        <div className="mt-2 space-y-2 text-xs text-slate-600">
          <p>
            来源资料：
            {detail.data?.sources.length
              ? detail.data.sources.map(source => source.title).join("、")
              : "未关联（可能使用人工确认说明）"}
          </p>
          {history.data?.length ? (
            <div className="rounded bg-slate-50 p-3">
              <p className="font-medium text-slate-700">修订历史</p>
              {history.data.map(revision => (
                <p key={revision.id} className="mt-1">
                  第{revision.revision}版：{revision.changeReason} ·{" "}
                  {new Date(revision.createdAt ?? 0).toLocaleString("zh-CN")}
                </p>
              ))}
            </div>
          ) : (
            <p>暂无正式需求修订。</p>
          )}
        </div>
      )}
    </div>
  );
}

function DecisionDetails({
  decisionId,
  decisionVersion,
  projectVersion,
  canEdit,
  onChanged,
  run,
}: {
  decisionId: number;
  decisionVersion: number;
  projectVersion: number;
  canEdit: boolean;
  onChanged: () => Promise<void>;
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const utils = trpc.useUtils();
  const detail = trpc.decision.get.useQuery(
    { decisionId },
    { enabled: open, retry: false }
  );
  const addOption = trpc.decision.addOption.useMutation({
    onSuccess: async () => {
      await utils.decision.get.invalidate({ decisionId });
      await onChanged();
    },
  });
  return (
    <div className="mt-3 border-t pt-2">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setOpen(value => !value)}
        >
          {open ? "收起方案与证据" : "查看候选方案与证据"}
        </Button>
        {canEdit && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const title = window.prompt("候选方案名称");
              if (!title?.trim()) return;
              const pros = window.prompt("优点（可选）") || null;
              const cons = window.prompt("缺点（可选）") || null;
              const rejectionReason =
                window.prompt("若不采用，请填写原因（可选）") || null;
              run(() =>
                addOption.mutateAsync({
                  decisionId,
                  expectedDecisionVersion: decisionVersion,
                  expectedProjectVersion: projectVersion,
                  title,
                  pros,
                  cons,
                  cost: null,
                  risk: null,
                  selected: false,
                  rejectionReason,
                })
              );
            }}
          >
            添加候选方案
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2 text-xs text-slate-600">
          <p>
            来源资料：
            {detail.data?.sources.length
              ? detail.data.sources.map(source => source.title).join("、")
              : "未关联（可能使用人工确认说明）"}
          </p>
          {detail.data?.options.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {detail.data.options.map(option => (
                <div key={option.id} className="rounded bg-slate-50 p-3">
                  <p className="font-medium text-slate-800">
                    {option.title}
                    {option.selected === 1 ? "（采用）" : ""}
                  </p>
                  {option.pros && <p className="mt-1">优点：{option.pros}</p>}
                  {option.cons && <p>缺点：{option.cons}</p>}
                  {option.cost && <p>成本：{option.cost}</p>}
                  {option.risk && <p>风险：{option.risk}</p>}
                  {option.rejectionReason && (
                    <p>未采用原因：{option.rejectionReason}</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p>尚未记录候选方案。</p>
          )}
        </div>
      )}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="rounded-lg border border-dashed p-8 text-center text-sm text-slate-500">
      <FileText className="mx-auto mb-2 h-8 w-8 text-slate-300" />
      <p>{text}</p>
    </div>
  );
}
