import { useState } from "react";
import { GitBranch, Trash2 } from "lucide-react";
import { pendingCleanupMessage, useLibraryPurge } from "./useLibraryPurge";
import { trpc } from "@/providers/trpc";
import { FileIcon } from "@/components/project/fusion/LibraryDocuments";
import { materialTime } from "@/components/project/fusion/LibraryData";

export type BinRow = {
  kind: "文件" | "仓库";
  id: string;
  name: string;
  date: string;
  stage?: string;
  version?: number;
  operator: string;
};

type Props = {
  projectId: number;
  sample: boolean;
  sampleRows: BinRow[];
  search: string;
  busy: boolean;
  canRestore: (row: BinRow) => boolean;
  onRestore: (row: BinRow) => void;
  userId?: number;
  canPurge: boolean;
  refresh: () => Promise<void>;
};

export function LibraryRecycleBin(props: Props) {
  const {projectId, userId, sample, canPurge} = props;
  return <ScopedRecycleBin key={`${projectId}:${userId ?? "guest"}:${sample}:${canPurge}`} {...props} />;
}

// Remount when the visible project, actor or permission changes. An open dialog, an
// outstanding operation and its session-storage lookup all belong to that single scope.
function ScopedRecycleBin({projectId, sample, sampleRows, search, busy, canRestore, onRestore, userId, canPurge, refresh}: Props) {
  const [type, setType] = useState("");
  const kind = type === "文件" ? "file" : type === "仓库" ? "repository" : undefined;
  const query = search.trim();
  const allowPurge = !sample && canPurge && userId !== undefined;
  const purge = useLibraryPurge(projectId, userId, allowPurge, refresh);
  const actionBusy = busy || purge.busy;
  const pendingCleanup = allowPurge ? (purge.pending.data ?? []) : [];
  const result = trpc.libraryRecycle.list.useQuery(
    {projectId, ...(kind ? {kind} : {}), ...(query ? {search: query} : {})},
    {enabled: !sample, staleTime: 0}
  );
  const rows: BinRow[] = sample
    ? sampleRows.filter(row => (!type || row.kind === type) && row.name.toLowerCase().includes(query.toLowerCase()))
    : (result.data ?? []).map(row => ({
      id: row.id, name: row.name, kind: row.kind === "file" ? "文件" : "仓库",
      date: row.deletedAt, version: row.version, operator: row.deletedByName,
    }));
  return (
    <>
      <div className="fl-bin-select">
        <select
          value={type}
          aria-label="回收站记录类型"
          onChange={e => setType(e.target.value)}
        >
          <option value="">全部类型</option>
          <option value="文件">资料文件</option>
          <option value="仓库">代码仓库</option>
        </select>
      </div>
      {!sample && result.isError && <p role="alert">无法读取回收站 <button onClick={() => void result.refetch()}>重试</button></p>}
      {!sample && result.isLoading && <p>正在读取回收站…</p>}
      {allowPurge && purge.unconfirmed && !purge.busy && <div role="alert">
        《{purge.unconfirmed.name}》的删除结果待核对。
        <button className="fl-link" disabled={busy} onClick={() => void purge.verify()}>核对原操作结果</button>
      </div>}
      {allowPurge && purge.pending.isError && <p role="alert">待清理记录读取失败。
        <button className="fl-link" onClick={() => void purge.pending.refetch()}>重新读取</button>
      </p>}
      {pendingCleanup.length > 0 && <section aria-label="待清理原文件">
        <h3>待清理原文件</h3>
        {pendingCleanup.map(row => <article className="fl-row fl-trash-row" key={row.operationId}>
          <div className="fl-info">
            <strong>{row.name}</strong>
            <span className="fl-meta">{pendingCleanupMessage(row)}</span>
          </div>
          <div className="fl-trash-actions">
            <button className="fl-link" disabled={actionBusy} onClick={() => void purge.retry(row)}>重试清理</button>
          </div>
        </article>)}
      </section>}
      {rows.map(r => (
        <article
          className="fl-row fl-trash-row"
          key={r.kind + r.id}
        >
          {r.kind === "文件" ? (
            <FileIcon name={r.name} />
          ) : (
            <span className="fl-repo-icon">
              <GitBranch size={22} />
            </span>
          )}
          <div className="fl-info">
            <strong>{r.name}</strong>
            <div className="fl-meta">
              <span>
                {r.kind === "文件"
                  ? (r.stage ? "资料文件 · " + r.stage : "资料文件")
                  : "代码仓库"}
              </span>
              <span>删除于 {materialTime(r.date)}</span>
              <span>
                操作人：{r.operator}
              </span>
            </div>
          </div>
          {(canRestore(r) || allowPurge) && (
            <div className="fl-trash-actions">
              {canRestore(r) && <button
                className="fl-link"
                disabled={actionBusy || (allowPurge && !!purge.unconfirmed)}
                onClick={() => onRestore(r)}
              >
                恢复
              </button>}
              {allowPurge && <button className="fl-link fl-danger"
                disabled={actionBusy || !!purge.unconfirmed || r.version === undefined}
                onClick={() => void purge.open(r)}>彻底删除</button>}
            </div>
          )}
        </article>
      ))}
      {!rows.length && (sample || result.isSuccess) && (
        <div className="fl-trash-empty">
          <Trash2 size={30} />
          <strong>
            {search.trim() || type
              ? "没有匹配的回收记录"
              : "回收站为空"}
          </strong>
          <p>
            {search.trim() || type
              ? "调整搜索内容或类型后重试。"
              : "删除的资料文件和代码仓库会显示在这里。"}
          </p>
        </div>
      )}
    </>
  );
}
