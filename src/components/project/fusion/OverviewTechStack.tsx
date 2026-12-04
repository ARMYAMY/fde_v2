import { useRef, useState, type ReactNode } from "react";
import { TRPCClientError } from "@trpc/client";
import { TechStackRowsSchema, type SaveTechStackInput, type TechStackRow } from "@contracts/projectTechStack";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { trpc } from "@/providers/trpc";
import { isBrowserProject } from "./demo/enabled";
import { stackColumns, type OverviewExtras } from "./OverviewData";

type Snapshot = { version: number; rows: TechStackRow[] };
type Pending = { input: SaveTechStackInput; draftAtSend: TechStackRow[] };

function ReadTable({ rows }: { rows: TechStackRow[] }) {
  if (!rows.length) return <p className="fo-arch-empty">暂未记录技术栈选型</p>;
  return <div className="fo-table-scroll">
    <table className="fo-stack-table">
      <thead><tr>{stackColumns.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
        {stackColumns.map(([key]) => <td key={key}>{row[key] || "—"}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function emptyRow(): TechStackRow {
  return { id: crypto.randomUUID(), item: "", selection: "", version: "", purpose: "" };
}

function StackEditor({ initial, snapshot, projectId, demo, saveDemo, onClose }: {
  initial: Snapshot;
  snapshot: Snapshot;
  projectId: number;
  demo: boolean;
  saveDemo: (original: TechStackRow[], rows: TechStackRow[]) => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const notify = useNotify();
  const utils = trpc.useUtils();
  const mutation = trpc.project.saveTechStack.useMutation({ retry: false });
  const [base, setBase] = useState(initial);
  const [rows, setRows] = useState(initial.rows);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  async function loadConflict() {
    setConflict(true);
    setLatest(null);
    try {
      const current = demo ? snapshot : await utils.client.project.getTechStack.query({ projectId });
      setLatest(current);
      setMessage("技术栈已有更新。请核对共享表与下方草稿，确认后再保存。");
    } catch {
      setMessage("技术栈已有更新，暂时无法读取最新表格。草稿已保留。");
    }
  }

  async function submit() {
    if (saving.current || conflict) return;
    let attempt = pending;
    if (!attempt) {
      const existing = new Set(base.rows.map(row => row.id));
      const blank = rows.findIndex(row => existing.has(row.id) && stackColumns.every(([key]) => !row[key].trim()));
      if (blank >= 0) {
        setMessage("第 " + (blank + 1) + " 行：请填写技术项，或使用「移除」删除该行。");
        return;
      }
      const parsed = TechStackRowsSchema.safeParse(rows);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const [index, column] = issue.path;
        const label = stackColumns.find(([key]) => key === column)?.[1];
        setMessage((typeof index === "number" ? "第 " + (index + 1) + " 行" + (label ? "「" + label + "」" : "") + "：" : "") + issue.message);
        return;
      }
      attempt = {
        input: { projectId, rows: parsed.data, expectedVersion: base.version, operationId: crypto.randomUUID() },
        draftAtSend: rows,
      };
    }
    saving.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (demo) {
        saveDemo(base.rows, attempt.input.rows);
        notify.success("技术栈已保存");
        onClose();
        return;
      }
      // A retry sends the frozen original request, even if the user has since edited the draft.
      const current = await mutation.mutateAsync(attempt.input);
      setPending(null);
      utils.project.getTechStack.setData({ projectId }, prev =>
        prev && prev.version > current.version ? prev : current
      );
      void utils.project.getTechStack.invalidate({ projectId });
      void utils.project.getOverview.invalidate({ projectId });
      void utils.project.get.invalidate({ projectId });
      void utils.project.list.invalidate();
      if (current.version > attempt.input.expectedVersion + 1) {
        setConflict(true);
        setLatest(current);
        setMessage("上次保存已确认，之后共享表又有更新。请核对最新表格与当前草稿。");
      } else if (attempt.draftAtSend !== rows) {
        setBase(current);
        setMessage("上次保存已确认。此后编辑的内容仍在草稿中，可继续保存。");
      } else {
        notify.success("技术栈已保存");
        onClose();
      }
    } catch (error) {
      const code = error instanceof TRPCClientError ? error.data?.code : undefined;
      if (code === "CONFLICT" || (demo && error instanceof Error && error.message === "技术栈已有更新")) {
        setPending(null);
        await loadConflict();
      } else if (!demo && (!code || code === "INTERNAL_SERVER_ERROR" || code === "TIMEOUT")) {
        setPending(attempt);
        setMessage("未能确认上次保存结果。恢复连接后可用原请求核对并重试，草稿已保留。");
      } else {
        setPending(null);
        setMessage(error instanceof Error ? error.message : "技术栈保存失败，请重试。");
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function remove(row: TechStackRow) {
    if (await confirm({
      title: "删除这条技术选型？", details: <p className="break-words">{row.item || "未命名技术项"}</p>,
      confirmLabel: "删除", tone: "danger",
    })) setRows(previous => previous.filter(entry => entry.id !== row.id));
  }
  function close() {
    if (saving.current) return;
    if (pending && !demo) void utils.project.getTechStack.invalidate({ projectId });
    onClose();
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} showCloseButton={!busy} className="fo-dialog">
      <DialogHeader><DialogTitle>编辑技术栈选型</DialogTitle></DialogHeader>
      {conflict && <section aria-label="最新共享技术栈" className="rounded border p-3">
        <h3 className="mb-1 text-sm font-medium">最新共享技术栈</h3>
        {latest ? <>
          <ReadTable rows={latest.rows} />
          <Button size="sm" variant="outline" onClick={() => {
            setBase(latest);
            setLatest(null);
            setConflict(false);
            setMessage("已核对最新版本。请调整草稿后保存整表。");
          }}>已核对，继续编辑</Button>
        </> : <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadConflict()}>重新读取共享表</Button>}
      </section>}
      <div className="fo-table-scroll">
        <table className="fo-stack-table fo-stack-editor">
          <thead><tr>{[...stackColumns.map(([, label]) => label), "操作"].map(label =>
            <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={row.id}>
            {stackColumns.map(([key, label]) => <td key={key}><input
              aria-label={label + " " + (index + 1)} value={row[key]} disabled={busy}
              onChange={event => {
                const value = event.currentTarget.value;
                setRows(previous => previous.map(entry => entry.id === row.id ? { ...entry, [key]: value } : entry));
              }} /></td>)}
            <td><Button variant="ghost" size="sm" aria-label={"移除技术项 " + (index + 1)}
              disabled={busy} onClick={() => void remove(row)}>移除</Button></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div><Button size="sm" variant="outline" disabled={busy}
        onClick={() => setRows(previous => [...previous, emptyRow()])}>添加技术项</Button></div>
      {message && <p className="fo-error" role="alert">{message}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button disabled={busy || conflict} onClick={() => void submit()}>
          {busy ? "保存中…" : pending ? "核对并重试上次保存" : "保存技术栈"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function OverviewTechStack({ projectId, canEdit, model, save, children }: {
  projectId: number;
  canEdit: boolean;
  model: OverviewExtras;
  save: (update: (prev: OverviewExtras) => OverviewExtras) => void;
  children: ReactNode;
}) {
  const demo = isBrowserProject(projectId);
  const query = trpc.project.getTechStack.useQuery({ projectId }, { enabled: !demo, retry: false });
  const [editing, setEditing] = useState<Snapshot | null>(null);
  const snapshot = demo ? { version: 0, rows: model.stack } : query.data;
  const readError = !demo && query.isError;
  return <section className="fo-stack" aria-label="技术栈选型">
    <header>
      <h3>技术栈选型</h3>
      {canEdit && <Button variant="outline" size="sm" disabled={!snapshot || readError}
        onClick={() => { if (snapshot) setEditing(snapshot); }}>编辑技术栈</Button>}
    </header>
    {readError ? <p role="alert" className="fo-error">技术栈读取失败。{query.error?.message}{" "}
      <button className="underline" onClick={() => void query.refetch()}>重试读取</button>
    </p> : snapshot ? <ReadTable rows={snapshot.rows} /> : <p role="status">正在加载技术栈…</p>}
    {!demo && model.stack.length > 0 && <details className="fo-legacy">
      <summary>本机旧技术栈（未同步）</summary>
      <p>仅供人工核对和复制。</p>
      <ReadTable rows={model.stack} />
    </details>}
    {children}
    {canEdit && editing && <StackEditor initial={editing} snapshot={snapshot ?? editing}
      projectId={projectId} demo={demo} onClose={() => setEditing(null)}
      saveDemo={(original, rows) => save(prev => {
        if (JSON.stringify(prev.stack) !== JSON.stringify(original)) throw Error("技术栈已有更新");
        return { ...prev, stack: rows };
      })} />}
  </section>;
}
