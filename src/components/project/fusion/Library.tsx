import { LibraryRecycleBin, type BinRow } from "@/features/project/library/LibraryRecycleBin";
import { useLibraryRecycle } from "@/features/project/library/useLibraryRecycle";
import { BatchUploadDocuments } from "@/features/project/library/BatchUploadDocuments";
import { LibraryMetadataEditor, type LibraryMetadataDraft } from "@/features/project/library/LibraryMetadataEditor";
import { libraryDisplayName, libraryStage } from "../../../../domain/project/libraryMetadata";
import { LegacyRepositoryRecords } from "./LegacyRepositoryRecords";
import { useLibraryRepositories } from "./useLibraryRepositories";
import { Fragment, useRef, useState } from "react";
import { Link } from "react-router";
import {
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { isBrowserProject } from "./demo/enabled";
import { useProjectLocal } from "./localState";
import {
  materialTime,
  materialStages,
  prettySize,
  type LocalFile,
  type FileExtras,
  type Material,
  type RepositoryRecord,
} from "./LibraryData";
import {
  LibraryRepositories,
  RowActions,
  type RepoView,
} from "./LibraryRepositories";
import { presentationValues, type Presentation } from "./catalog";
import { LibraryPreview } from "@/features/project/library/LibraryPreview";
import { FileIcon } from "./LibraryDocuments";
import "./Library.css";

const all = "全部资料",
  repoCategory = "代码仓库",
  bin = "回收站";
type LibraryProps = {projectId: number; canEdit: boolean};
export function FusionLibrary(props: LibraryProps) {
  const { user } = useAuth();
  return <ProjectLibrary key={props.projectId + ":" + (user?.id ?? "")} {...props} />;
}
function ProjectLibrary({projectId, canEdit}: LibraryProps) {
  const { user } = useAuth();
  const detail = trpc.project.get.useQuery({ projectId });
  const flags = trpc.project.featureFlags.useQuery();
  const files = trpc.projectMemory.listSources.useQuery({
    projectId,
    includeArchived: false,
  }, { staleTime: 0 });
  const sample = isBrowserProject(projectId);
  const { repositories, saveRecord } = useLibraryRepositories(projectId, !sample && !!detail.data);
  const utils = trpc.useUtils();
  const [metadata, setMetadata] = useProjectLocal<FileExtras>(
    projectId,
    "libraryFiles",
    {}
  );
  const [localFiles, setLocalFiles] = useProjectLocal<LocalFile[]>(
    projectId,
    "libraryLocalFiles",
    []
  );
  const [repoRecords, setRepoRecords] = useProjectLocal<RepositoryRecord[]>(
    projectId,
    "libraryRepos",
    []
  );
  const [presentation] = useProjectLocal<Presentation>(
    projectId,
    "presentation",
    {}
  );
  const [category, setCategory] = useState(all);
  const [query, setQuery] = useState("");
  const [repoView, setRepoView] = useState<RepoView>({ mode: "list" });
  const [upload, setUpload] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [edit, setEdit] = useState<LibraryMetadataDraft | null>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const notify = useNotify();
  const confirm = useConfirm();
  const editable =
    !!user &&
    canEdit &&
    detail.data?.abilities.canEdit === true &&
    flags.data?.projectMemoryWrite === true;
  const manage = editable && detail.data?.abilities.canManage === true;
  const raw = files.data?.canReadRaw === true;
  const members = detail.data?.members ?? [];
  const materials: Material[] = (files.data?.items ?? []).map(source => {
    const id = String(source.id),
      original = source.originalFileName;
    const name = libraryDisplayName(source.title, original);
    return {
      id,
      name,
      stage: libraryStage(source.materialStage),
      createdAt: new Date(source.createdAt ?? source.occurredAt).toISOString(),
      uploader:
        members.find(m => m.userId === source.createdBy)?.displayName ||
        members.find(m => m.userId === source.createdBy)?.username ||
        "原项目成员",
      size: source.fileSize,
      deletedAt: sample ? metadata[id]?.deletedAt : undefined,
      source,
    };
  });
  if (raw)
    for (const local of localFiles)
      materials.push({
        id: local.id,
        name: local.name,
        stage: metadata[local.id]?.stage || "其他",
        createdAt: local.createdAt,
        uploader: local.uploader,
        size: local.size,
        deletedAt: metadata[local.id]?.deletedAt,
        local,
      });
  const activeFiles = materials.filter(
    m => !m.deletedAt && (m.source && !sample ? true : sample && !metadata[m.id]?.purged)
  );
  const repos: RepositoryRecord[] = sample ? repoRecords : repositories.data ?? [];
  const activeRepos = repos
    .filter(r => !r.deletedAt && !r.purged)
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name)
    );
  const remoteBin = trpc.libraryRecycle.list.useQuery({projectId}, {enabled: !sample && !!detail.data, staleTime: 0});
  const sampleTrash: BinRow[] = sample ? [
    ...materials
      .filter(m => m.deletedAt && !metadata[m.id]?.purged)
      .map(m => ({
        id: m.id,
        name: m.name,
        date: m.deletedAt!,
        kind: "文件" as const,
        stage: m.stage,
        operator: "—",
      })),
    ...repos
      .filter(r => r.deletedAt && !r.purged)
      .map(r => ({
        id: r.id,
        name: r.name,
        date: r.deletedAt!,
        kind: "仓库" as const,
        stage: repoCategory,
        operator: "—",
      })),
  ].sort((a, b) => b.date.localeCompare(a.date)) : [];
  const shown = activeFiles.filter(
    f =>
      (category === all || category === f.stage) &&
      f.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  const binCount = sample ? sampleTrash.length : remoteBin.data?.length;
  const selectedFile = materials.find(f => f.id === preview);
  const patchFile = (id: string, fields: FileExtras[string]) =>
    setMetadata(current => ({
      ...current,
      [id]: { ...current[id], ...fields },
    }));
  const putRepo = (r: RepositoryRecord) =>
    setRepoRecords(current => [r, ...current.filter(old => old.id !== r.id)]);
  const refresh = async () => {
    await Promise.all([
      utils.project.get.invalidate({ projectId }),
      utils.project.getOverview.invalidate({ projectId }),
      utils.projectMemory.listSources.invalidate({ projectId }),
      utils.libraryRepositories.list.invalidate({ projectId }),
      utils.githubIntegration.listRepositories.invalidate({ projectId }),
      utils.libraryRecycle.list.invalidate({ projectId }),
    ]);
  };
  const serverRecycle = useLibraryRecycle(refresh);
  async function perform(action: () => Promise<void>) {
    if (lock.current || !editable) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      notify.error("操作失败", e instanceof Error ? e.message : "请重试");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const latestVersion = async () => {
    // A second recovered upload can cancel an in-flight cache refresh. Keep this read independent.
    const { project, abilities } = await utils.client.project.get.query({ projectId });
    return abilities.canEdit ? project.version : null;
  };
  function selectCategory(next: string) {
    setCategory(next);
    setQuery("");
    setRepoView({ mode: "list" });
    setPreview(null);
    setEdit(null);
  }
  async function recycle(kind: "文件" | "仓库", id: string, name: string, version?: number) {
    if (!(await confirm({
      title: kind === "文件" ? "删除这份资料？" : "删除代码仓库？",
      description: name,
      details: kind === "文件" ? "资料将从当前列表移出，恢复后可再次访问原记录。"
        : id.startsWith("github:") ? "回收期间暂停此绑定的同步，远端仓库保持原样。" : "回收后可从回收站恢复这条仓库记录。",
      confirmLabel: "移入回收站", tone: "danger",
    }))) return;
    if (sample) {
      const deletedAt = new Date().toISOString();
      if (kind === "文件") patchFile(id, {deletedAt});
      else {
        const record = repos.find(row => row.id === id);
        if (!record) throw new Error("仓库已更新，请刷新后重试");
        putRepo({...record, deletedAt});
      }
    } else {
      if (version === undefined) throw new Error("无法确认记录版本，请刷新后重试");
      await serverRecycle.change({projectId, kind:kind === "文件" ? "file" : "repository", id, expectedVersion:version},name,"recycle");
    }
    notify.success("已移入回收站");
  }
  async function restore(row: BinRow) {
    if (!(await confirm({
      title:"恢复这条记录？", description:row.name, details:"恢复后，有权限的成员可以再次从资料库访问原记录。",
      confirmLabel:"恢复", tone:"brand",
    }))) return;
    if (!sample) {
      if (row.version === undefined) throw new Error("无法确认记录版本，请刷新后重试");
      await serverRecycle.change({projectId, kind:row.kind === "文件" ? "file" : "repository", id:row.id, expectedVersion:row.version},row.name,"restore");
    } else if (row.kind === "仓库") {
      const record = repos.find(r => r.id === row.id);
      if (!record) throw new Error("未找到仓库记录");
      if (activeRepos.some(r => r.name.toLowerCase() === record.name.toLowerCase() || r.url === record.url))
        throw new Error("存在同名或同地址的仓库，无法恢复");
      putRepo({...record, deletedAt:undefined});
    } else {
      if (activeFiles.some(f => f.name.toLowerCase() === row.name.toLowerCase())) throw new Error("存在同名资料，无法恢复");
      patchFile(row.id, {deletedAt:undefined});
    }
    notify.success("已恢复");
  }
  async function saveRepository(record: RepositoryRecord, existing: boolean) {
    if (!editable) throw new Error("当前无权编辑仓库");
    if (sample) putRepo(record);
    else await saveRecord(record, existing);
    notify.success("仓库已保存");
  }

  if ((!detail.data && detail.isLoading) || (!files.data && files.isLoading))
    return <p className="fl-empty">正在读取项目资料…</p>;
  if (!detail.data || (!files.data && files.isError))
    return (
      <p role="alert">
        {detail.error?.message || files.error?.message || "无法读取项目资料"}{" "}
        <button
          onClick={() => {
            void detail.refetch();
            void files.refetch();
          }}
        >
          重试
        </button>
      </p>
    );
  return (
    <section className="fl-library">
      {serverRecycle.pending && !busy && <div role="alert">
        待核对：{serverRecycle.pending.name}
        <Button variant="outline" onClick={() => void perform(async () => {
          await serverRecycle.retry();
          notify.success("原操作结果已确认");
        })}>核对原操作结果</Button>
      </div>}
      <header className="fl-toolbar">
        <strong>
          项目资料库
          {category !== repoCategory && category !== bin
            ? " · " + activeFiles.length + "份资料"
            : ""}
        </strong>
        <div className="fl-actions">
          {category !== bin &&
            editable &&
            (category !== repoCategory || repoView.mode === "list") && (
              <Button
                size="sm"
                onClick={() =>
                  category === repoCategory
                    ? setRepoView({ mode: "add" })
                    : setUpload(true)
                }
              >
                {category === repoCategory ? (
                  <Plus size={15} />
                ) : (
                  <Upload size={15} />
                )}{" "}
                {category === repoCategory ? "添加仓库" : "上传资料"}
              </Button>
            )}
          {category !== repoCategory &&
            category !== bin &&
            detail.data.customerName && (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={
                    "/customers/" + encodeURIComponent(detail.data.customerName)
                  }
                >
                  查看客户知识包
                </Link>
              </Button>
            )}
        </div>
      </header>
      <div className="fl-layout">
        <nav className="fl-sidebar" aria-label="项目资料分类">
          <h3>
            <FolderOpen size={16} />
            项目资料
          </h3>
          {[all, ...materialStages, repoCategory, bin].map(name => (
            <Fragment key={name}>
              {name === repoCategory && (
                <div className="fl-separator" role="separator" />
              )}
              <button
                aria-current={name === category ? "page" : undefined}
                className={name === category ? "active" : ""}
                onClick={() => selectCategory(name)}
              >
                {name === bin ? (
                  <Trash2 size={15} />
                ) : name === repoCategory ? (
                  <GitBranch size={15} />
                ) : (
                  <Folder size={15} />
                )}
                <span>{name}</span>
                <small>
                  {name === all
                    ? (files.data?.counts?.total ?? activeFiles.length)
                    : name === repoCategory
                      ? activeRepos.length
                      : name === bin
                        ? (binCount ?? "…")
                        : (files.data?.counts?.stages[name] ?? activeFiles.filter(f => f.stage === name).length)}
                </small>
              </button>
            </Fragment>
          ))}
        </nav>
        <div className="fl-content fl-panel">
          {category === repoCategory ? (
            <>
              {!sample && repoView.mode === "list" && <LegacyRepositoryRecords records={repoRecords} />}
              {repositories.isError && (
                <p role="alert">
                  仓库列表读取失败{" "}
                  <button onClick={() => void repositories.refetch()}>重试</button>
                </p>
              )}
              <LibraryRepositories
                key={projectId}
                entries={activeRepos}
                view={repoView}
                setView={setRepoView}
                canEdit={editable}
                people={members.map(m => ({id: m.userId, name: m.displayName || m.username}))}
                defaultMaintainer={members.find(m => m.userId === user?.id)?.userId ?? null}
                projectName={detail.data.project.name}
                onSave={saveRepository}
                local={sample}
                canRemove={r => !serverRecycle.pending && (sample || !r.id.startsWith("github:") || manage)}
                onRemove={r => perform(() => recycle("仓库", r.id, r.name, r.version))}
              />
            </>
          ) : (
            <>
              <div className="fl-heading">
                <div className="fl-title-group">
                  <h2>{category}</h2>
                  {category === bin && <small>{binCount ?? "…"} 条记录</small>}
                </div>
                <label className="fl-search">
                  <Search size={15} />
                  <input
                    aria-label={
                      category === bin ? "搜索文件或仓库" : "搜索文件名"
                    }
                    maxLength={200}
                    value={query}
                    placeholder={
                      category === bin ? "搜索文件或仓库" : "搜索文件名"
                    }
                    onChange={e => setQuery(e.target.value)}
                  />
                </label>
              </div>
              {category === bin ? (
                  <LibraryRecycleBin projectId={projectId} sample={sample} sampleRows={sampleTrash}
                    search={query} busy={busy || !!serverRecycle.pending} userId={user?.id}
                    canPurge={!!detail.data.abilities.canManage && flags.data?.projectMemoryWrite === true} refresh={refresh}
                    canRestore={row => editable && (sample || !row.id.startsWith("github:") || manage)}
                    onRestore={row => void perform(() => restore(row))} />
              ) : (
                <>
                  {shown.map(f => (
                    <article className="fl-row" key={f.id}>
                      <FileIcon name={f.name} />
                      <div className="fl-info">
                        <button
                          className="fl-name"
                          title={f.name}
                          onClick={() => setPreview(f.id)}
                        >
                          {f.name}
                        </button>
                        <div className="fl-meta">
                          <span className="fl-stage" title="所属阶段">
                            {f.stage}
                          </span>
                          <span>{f.uploader}</span>
                          <span>{materialTime(f.createdAt)}</span>
                          <span>{prettySize(f.size)}</span>
                        </div>
                      </div>
                      <div className="fl-row-actions">
                        <button
                          className="fl-link"
                          onClick={() => setPreview(f.id)}
                        >
                          预览
                        </button>
                        {editable && (
                          <RowActions
                            label={f.name}
                            items={[
                              {
                                label: "重命名",
                                action: () => { setEdit({source:f.source, localId:f.local?.id, name:f.name, mode:"name", value:f.name}); },
                              },
                              {
                                label: "调整阶段",
                                action: () => { setEdit({source:f.source, localId:f.local?.id, name:f.name, mode:"stage", value:f.stage}); },
                              },
                              ...(!serverRecycle.pending ? [{
                                label: "删除资料",
                                danger: true,
                                action: () =>
                                  void perform(() =>
                                    recycle("文件", f.id, f.name, f.source?.version)
                                  ),
                              }] : []),
                            ]}
                          />
                        )}
                      </div>
                    </article>
                  ))}
                  {!shown.length && (
                    <div className="fl-empty">
                      <FileText size={20} />
                      <p>
                        {query.trim()
                          ? "没有匹配的资料。"
                          : "当前分类还没有资料。"}
                      </p>
                      {editable && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setUpload(true)}
                        >
                          上传资料
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      {!sample && raw && (localFiles.length > 0 || Object.keys(metadata).length > 0) && <aside className="fl-empty">
        <p>本机旧分类仍保留，当前共享列表以服务端为准。</p>
        {localFiles.length > 0 && <p>此浏览器另有 {localFiles.length} 份本地资料，未计入共享列表和数量，不会自动上传或迁移。</p>}
        {localFiles.map(file => <button key={file.id} className="fl-link" onClick={() => setPreview(file.id)}>{file.name}</button>)}
      </aside>}
      {upload && editable && user && (
        <BatchUploadDocuments
          actorId={user.id}
          stage={
            materialStages.includes(category)
              ? category
              : materialStages.includes(
                    presentationValues(detail.data, presentation).stage
                  )
                ? presentationValues(detail.data, presentation).stage
                : "其他"
          }
          projectId={projectId}
          latestVersion={latestVersion}
          onChanged={refresh}
          onClose={saved => { setUpload(false); if (saved) notify.success(saved); }}
        />
      )}
      {selectedFile && user && (
        <LibraryPreview
          key={[projectId, user.id, selectedFile.id, selectedFile.source?.version, raw].join(":")}
          item={selectedFile}
          projectId={projectId}
          sample={sample}
          allowRaw={raw}
          onClose={() => setPreview(null)}
        />
      )}
      {edit && <LibraryMetadataEditor projectId={projectId} draft={edit} canEdit={editable}
        onLocalSave={sample && edit.localId ? value => {
          if (edit.mode === "stage") patchFile(edit.localId!, {stage:value});
          else {
            if (activeFiles.some(file => file.id !== edit.localId && file.name.toLowerCase() === value.toLowerCase()))
              throw Error("存在同名资料");
            setLocalFiles(rows => rows.map(row => row.id === edit.localId ? {...row,name:value} : row));
          }
        } : undefined}
        onChanged={refresh} onClose={() => setEdit(null)} />}
    </section>
  );
}
