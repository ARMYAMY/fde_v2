import { useEffect, useRef, useState } from "react";
import {
  Copy,
  FileText,
  GitBranch,
  MoreHorizontal,
  Search,
} from "lucide-react";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { containsRepositorySecret, repositoryAddress } from "../../../../domain/project/libraryRepositories";
import { materialTime, type RepositoryRecord } from "./LibraryData";

export type RepoView =
  { mode: "list" } | { mode: "add" } | { mode: "edit" | "detail"; id: string };
type Props = {
  entries: RepositoryRecord[];
  view: RepoView;
  setView: (view: RepoView) => void;
  canEdit: boolean;
  people: {id: number; name: string}[];
  defaultMaintainer: number | null;
  projectName: string;
  onSave: (record: RepositoryRecord, existing: boolean) => Promise<void>;
  local?: boolean;
  canRemove?: (entry: RepositoryRecord) => boolean;
  onRemove?: (entry: RepositoryRecord) => Promise<void>;
};
export function RowActions({
  label,
  items,
}: {
  label: string;
  items: { label: string; action: () => void; danger?: boolean }[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={"更多操作 " + label}
          title="更多操作"
          className="fl-icon-button"
        >
          <MoreHorizontal size={18} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="fl-more-menu">
        {items.map(item => (
          <DropdownMenuItem
            key={item.label}
            className={item.danger ? "text-red-700" : undefined}
            onSelect={item.action}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RepoEditor({
  draft,
  isExisting,
  local,
  entries,
  people,
  onSave,
  onBack,
}: {
  draft: RepositoryRecord;
  isExisting: boolean;
  local: boolean;
  entries: RepositoryRecord[];
  people: {id: number; name: string}[];
  onSave: (r: RepositoryRecord) => Promise<void>;
  onBack: () => void;
}) {
  const [value, setValue] = useState(draft),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const field = (key: keyof RepositoryRecord, val: string) => {
    setError("");
    setValue(prev => ({ ...prev, [key]: val }));
  };
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const url = repositoryAddress(value.url.trim());
    if ([value.name, value.branch, value.description, value.url].some(containsRepositorySecret)) {
      setError("请移除仓库信息中的凭据");
      return;
    }
    if (!value.name.trim() || !url) {
      setError("请填写仓库名称和有效的 HTTP 或 HTTPS 仓库地址");
      return;
    }
    if (
      local && entries.some(
        r =>
          r.id !== value.id &&
          (r.name.toLowerCase() === value.name.trim().toLowerCase() ||
            r.url.replace(/\/$/, "") ===
              url.replace(/\/$/, ""))
      )
    ) {
      setError("项目内已存在同名或相同地址的仓库");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave({
        ...value,
        url,
        name: value.name.trim(),
        branch: value.branch.trim() || "main",
        description: value.description.trim(),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }
  const bound = draft.id.startsWith("github:");
  return (
    <form onSubmit={submit}>
      <h2>{isExisting ? "编辑代码仓库" : "添加代码仓库"}</h2>
      <fieldset className="fl-form" disabled={busy}>
        <label className="fl-field">
          仓库名称
          <input
            required
            autoFocus
            placeholder="例如：项目服务端"
            maxLength={80}
            value={value.name}
            onChange={e => field("name", e.target.value)}
          />
        </label>
        <label className="fl-field">
          仓库地址
          <input
            type="url"
            required
            maxLength={500}
            placeholder="https://git.example.com/team/repository"
            disabled={bound}
            value={value.url}
            onChange={e => field("url", e.target.value)}
          />
        </label>
        <div className="fl-form-pair">
          <label className="fl-field">
            维护成员
            <select
              value={value.maintainerId ?? ""}
              onChange={e => {
                const id = Number(e.target.value) || null;
                setValue(prev => ({ ...prev, maintainerId: id, maintainer: people.find(p => p.id === id)?.name ?? "" }));
              }}
            >
              <option value="">未指定</option>
              {value.maintainerId && !people.some(p => p.id === value.maintainerId) && (
                <option value={value.maintainerId}>{value.maintainer}</option>
              )}
              {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="fl-field">
            默认分支
            <input
              maxLength={80}
              placeholder="main"
              disabled={bound}
              value={value.branch}
              onChange={e => field("branch", e.target.value)}
            />
          </label>
        </div>
        <label className="fl-field">
          用途说明（选填）
          <textarea
            rows={3}
            maxLength={280}
            placeholder="简单说明这个仓库用于什么"
            value={value.description}
            onChange={e => field("description", e.target.value)}
          />
        </label>
        {draft.version !== value.version && (
          <div role="status">
            <p>服务器记录已更新：{draft.name} · {draft.url} · {draft.branch} · {draft.maintainer || "未指定"} · {draft.description}</p>
            <Button type="button" variant="outline" onClick={() => setValue(prev => ({...prev, version: draft.version}))}>
              已核对，保留我的填写
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <div className="fl-actions">
          <Button variant="outline" type="button" onClick={onBack}>
            取消
          </Button>
          <Button type="submit" disabled={draft.version !== value.version}>{busy ? "保存中…" : "保存仓库"}</Button>
        </div>
      </fieldset>
    </form>
  );
}

export function LibraryRepositories({
  entries,
  view,
  setView,
  canEdit,
  people,
  defaultMaintainer,
  projectName,
  onSave,
  onRemove,
  local = false,
  canRemove,
}: Props) {
  const [query, setQuery] = useState("");
  const notify = useNotify();
  const addressRef = useRef<HTMLInputElement>(null);
  const [copyFallback, setCopyFallback] = useState(false);
  useEffect(() => {
    if (copyFallback && view.mode === "detail") {
      addressRef.current?.focus();
      addressRef.current?.select();
    }
  }, [copyFallback, view]);
  const existing =
    "id" in view ? entries.find(r => r.id === view.id) : undefined;
  const back = () => {
    setCopyFallback(false);
    setView({ mode: "list" });
  };
  const copy = async (r: RepositoryRecord) => {
    try {
      await navigator.clipboard.writeText(r.url);
      setCopyFallback(false);
      notify.success("仓库地址已复制");
    } catch {
      setCopyFallback(true);
      setView({ mode: "detail", id: r.id });
      notify.error("请在详情中选择并复制仓库地址");
    }
  };
  if ((view.mode === "add" || (view.mode === "edit" && existing)) && canEdit)
    return (
      <RepoEditor
        key={existing?.id ?? "new"}
        draft={
          existing ?? {
            id: "local:" + crypto.randomUUID(),
            name: "",
            url: "",
            branch: "main",
            maintainerId: defaultMaintainer,
            maintainer: people.find(p => p.id === defaultMaintainer)?.name ?? "",
            description: "",
            createdAt: new Date().toISOString(),
          }
        }
        local={local}
        isExisting={!!existing}
        entries={entries}
        people={people}
        onSave={async value => {
          await onSave(value, !!existing);
          setQuery("");
          back();
        }}
        onBack={back}
      />
    );
  if (view.mode === "detail" && existing)
    return (
      <div>
        <h2>{existing.name}</h2>
        <p className="fl-detail-description">
          {existing.description || "暂无用途说明。"}
        </p>
        <div className="fl-field">
          <label htmlFor="fl-repo-address">仓库地址</label>
          <div className="fl-url">
            <input
              id="fl-repo-address"
              ref={addressRef}
              readOnly
              value={existing.url}
            />
            <Button variant="outline" onClick={() => void copy(existing)}>
              <Copy size={15} />
              复制地址
            </Button>
          </div>
        </div>
        {copyFallback && (
          <p className="fl-copy-help">地址已选中，可手动复制。</p>
        )}
        <dl className="fl-facts">
          {[
            ["维护成员", existing.maintainer || "未指定"],
            ["默认分支", existing.branch],
            ["添加时间", materialTime(existing.createdAt)],
            ["所属项目", projectName],
          ].map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="fl-actions">
          <Button variant="outline" onClick={back}>
            返回列表
          </Button>
          {canEdit && (
            <Button onClick={() => setView({ mode: "edit", id: existing.id })}>
              编辑仓库
            </Button>
          )}
        </div>
      </div>
    );
  const filtered = entries.filter(r =>
    (r.name + " " + r.url).toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <>
      <div className="fl-heading">
        <div className="fl-title-group fl-repo-title">
          <h2>代码仓库</h2>
          <small>{entries.length} 个仓库</small>
        </div>
        <label className="fl-search">
          <Search size={15} />
          <input
            aria-label="搜索仓库名称或地址"
            placeholder="搜索仓库名称或地址"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
      </div>
      {filtered.map(r => (
        <article className="fl-row fl-repository-row" key={r.id}>
          <span className="fl-repo-icon">
            <GitBranch size={22} />
          </span>
          <div className="fl-info">
            <button
              className="fl-name"
              onClick={() => setView({ mode: "detail", id: r.id })}
            >
              {r.name}
            </button>
            {r.description && (
              <p className="fl-repository-description">{r.description}</p>
            )}
            <span className="fl-repository-url" title={r.url}>
              {r.url.replace(/^https?:\/\//, "")}
            </span>
            <div className="fl-meta">
              <span title="默认分支">
                <GitBranch size={13} />
                {r.branch}
              </span>
              <span>维护成员：{r.maintainer || "未指定"}</span>
              <span>添加于 {materialTime(r.createdAt).slice(0, 10)}</span>
            </div>
          </div>
          <div className="fl-row-actions">
            <button
              className="fl-link"
              onClick={() => setView({ mode: "detail", id: r.id })}
            >
              详情
            </button>
            <button
              className="fl-icon-button"
              onClick={() => void copy(r)}
              aria-label={"复制 " + r.name + " 的地址"}
            >
              <Copy size={16} />
            </button>
            {canEdit && (
              <RowActions
                label={r.name}
                items={[
                  {
                    label: "编辑仓库",
                    action: () => setView({ mode: "edit", id: r.id }),
                  },
                  ...(onRemove && (!canRemove || canRemove(r)) ? [{
                    label: "移除仓库",
                    danger: true,
                    action: () => void onRemove(r),
                  }] : []),
                ]}
              />
            )}
          </div>
        </article>
      ))}
      {!filtered.length && (
        <div className="fl-empty">
          <FileText size={20} />
          <p>{query.trim() ? "没有匹配的仓库。" : "还没有添加代码仓库。"}</p>
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setView({ mode: "add" })}
            >
              添加仓库
            </Button>
          )}
        </div>
      )}
    </>
  );
}
