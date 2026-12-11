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
import { uploadLibraryOriginal } from "./uploadLibraryOriginal";
import { useProjectLocal } from "./localState";
import {
  materialTime,
  materialStages,
  prettySize,
  deleteLibraryBlob,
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
import { FileIcon, UploadDocuments, MaterialPreview } from "./LibraryDocuments";
import "./Library.css";

const all = "全部资料",
  repoCategory = "代码仓库",
  bin = "回收站";
type BinRow = {
  kind: "文件" | "仓库";
  id: string;
  name: string;
  date: string;
  stage: string;
};
export function FusionLibrary({
  projectId,
  canEdit,
}: {
  projectId: number;
  canEdit: boolean;
}) {
  const { user } = useAuth();
  const detail = trpc.project.get.useQuery({ projectId });
  const flags = trpc.project.featureFlags.useQuery();
  const files = trpc.projectMemory.listSources.useQuery({
    projectId,
    includeArchived: false,
  }, { staleTime: 0 });
  const sample = isBrowserProject(projectId);
  const { repositories, saveRecord } = useLibraryRepositories(projectId, !sample && !!detail.data);
  const archive = trpc.projectMemory.archiveSource.useMutation();
  const unbind = trpc.githubIntegration.unbindRepository.useMutation();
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
  const [type, setType] = useState("");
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
  const repos: RepositoryRecord[] = sample ? repoRecords : [
    ...(repositories.data ?? []),
    ...repoRecords.filter(r => r.deletedAt && !(repositories.data ?? []).some(entry => entry.id === r.id)),
  ];
  const activeRepos = repos
    .filter(r => !r.deletedAt && !r.purged)
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name)
    );
  const trash: BinRow[] = [
    ...materials
      .filter(m => m.deletedAt && !metadata[m.id]?.purged)
      .map(m => ({
        id: m.id,
        name: m.name,
        date: m.deletedAt!,
        kind: "文件" as const,
        stage: m.stage,
      })),
    ...repos
      .filter(r => r.deletedAt && !r.purged)
      .map(r => ({
        id: r.id,
        name: r.name,
        date: r.deletedAt!,
        kind: "仓库" as const,
        stage: repoCategory,
      })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const shown = activeFiles.filter(
    f =>
      (category === all || category === f.stage) &&
      f.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  const shownTrash = trash.filter(
    r =>
      (!type || r.kind === type) &&
      r.name.toLowerCase().includes(query.trim().toLowerCase())
  );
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
    ]);
  };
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
  const latestVersion = async () =>
    (await utils.project.get.fetch({ projectId }, { staleTime: 0 })).project
      .version;
  async function uploadFile(file: File, stage: string) {
    if (!user || !editable) throw new Error("当前无权上传资料");
    if (isBrowserProject(projectId))
      throw new Error("请选择服务端项目以上传原文件");
    const result = await uploadLibraryOriginal(
      file,
      projectId,
      await latestVersion(),
      stage
    );
    await refresh();
    notify.success(result.duplicate ? "该文件已存在" : "资料已保存");
  }
  function selectCategory(next: string) {
    setCategory(next);
    setQuery("");
    setType("");
    setRepoView({ mode: "list" });
    setPreview(null);
    setEdit(null);
  }
  async function recycle(kind: "文件" | "仓库", id: string, name: string) {
    if (
      !(await confirm({
        title: kind === "文件" ? "删除这份资料？" : "删除代码仓库？",
        description: name,
        confirmLabel: "移入回收站",
        tone: "danger",
      }))
    )
      return;
    const deletedAt = new Date().toISOString();
    if (kind === "文件") patchFile(id, { deletedAt });
    else {
      const r = repos.find(r => r.id === id);
      if (r) putRepo({ ...r, deletedAt });
    }
    notify.success("已移入回收站");
  }
  async function binAction(row: BinRow, purge: boolean) {
    if (
      !(await confirm({
        title: purge ? "彻底删除这条记录？" : "恢复这条记录？",
        description: row.name,
        confirmLabel: purge ? "彻底删除" : "恢复",
        tone: purge ? "danger" : "brand",
      }))
    )
      return;
    if (row.kind === "仓库") {
      const r = repos.find(x => x.id === row.id);
      if (!r) return;
      if (
        !purge &&
        activeRepos.some(
          x =>
            x.url.toLowerCase() === r.url.toLowerCase() ||
            x.name.toLowerCase() === r.name.toLowerCase()
        )
      )
        throw new Error("存在同名或同地址的仓库，无法恢复");
      if (purge && r.id.startsWith("github:")) {
        if (!manage) throw new Error("只有项目管理者可以移除服务器仓库绑定");
        await unbind.mutateAsync({ repositoryId: Number(r.id.slice(7)) });
      }
      if (purge) setRepoRecords(list => list.filter(x => x.id !== r.id));
      else putRepo({ ...r, deletedAt: undefined });
    } else {
      const f = materials.find(x => x.id === row.id);
      if (!f || !user) return;
      if (
        !purge &&
        activeFiles.some(x => x.name.toLowerCase() === f.name.toLowerCase())
      )
        throw new Error("存在同名资料，无法恢复");
      if (purge) {
        if (f.source)
          await archive.mutateAsync({
            sourceDocumentId: f.source.id,
            expectedVersion: f.source.version,
            expectedProjectVersion: await latestVersion(),
          });
        if (f.local || f.source?.sourceType === "note")
          await deleteLibraryBlob(user.id, projectId, f.id);
        if (f.local) setLocalFiles(list => list.filter(x => x.id !== row.id));
        patchFile(row.id, { purged: true });
      } else patchFile(row.id, { deletedAt: undefined });
    }
    await refresh();
    notify.success(purge ? "已彻底删除" : "已恢复");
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
                        ? trash.length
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
                onRemove={sample ? r => perform(() => recycle("仓库", r.id, r.name)) : undefined}
              />
            </>
          ) : (
            <>
              <div className="fl-heading">
                <div className="fl-title-group">
                  <h2>{category}</h2>
                  {category === bin && <small>{trash.length} 条记录</small>}
                </div>
                <label className="fl-search">
                  <Search size={15} />
                  <input
                    aria-label={
                      category === bin ? "搜索文件或仓库" : "搜索文件名"
                    }
                    value={query}
                    placeholder={
                      category === bin ? "搜索文件或仓库" : "搜索文件名"
                    }
                    onChange={e => setQuery(e.target.value)}
                  />
                </label>
              </div>
              {category === bin ? (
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
                  {shownTrash.map(r => (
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
                              ? "资料文件 · " + r.stage
                              : "代码仓库"}
                          </span>
                          <span>删除于 {materialTime(r.date)}</span>
                          <span>
                            操作人：{user?.displayName || user?.username || "—"}
                          </span>
                        </div>
                      </div>
                      {editable && (
                        <div className="fl-trash-actions">
                          <button
                            className="fl-link"
                            disabled={busy}
                            onClick={() =>
                              void perform(() => binAction(r, false))
                            }
                          >
                            恢复
                          </button>
                          <button
                            className="fl-danger"
                            disabled={busy}
                            onClick={() =>
                              void perform(() => binAction(r, true))
                            }
                          >
                            彻底删除
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                  {!shownTrash.length && (
                    <div className="fl-trash-empty">
                      <Trash2 size={30} />
                      <strong>
                        {query.trim() || type
                          ? "没有匹配的回收记录"
                          : "回收站为空"}
                      </strong>
                      <p>
                        {query.trim() || type
                          ? "调整搜索内容或类型后重试。"
                          : "删除的资料文件和代码仓库会显示在这里。"}
                      </p>
                    </div>
                  )}
                </>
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
                              ...(sample ? [{
                                label: "删除资料",
                                danger: true,
                                action: () =>
                                  void perform(() =>
                                    recycle("文件", f.id, f.name)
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
      {upload && editable && (
        <UploadDocuments
          stage={
            materialStages.includes(category)
              ? category
              : materialStages.includes(
                    presentationValues(detail.data, presentation).stage
                  )
                ? presentationValues(detail.data, presentation).stage
                : "其他"
          }
          onSave={uploadFile}
          onDone={() => {
            setUpload(false);
          }}
          onClose={() => setUpload(false)}
        />
      )}
      {selectedFile && user && (
        <MaterialPreview
          item={selectedFile}
          userId={user.id}
          projectId={projectId}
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
