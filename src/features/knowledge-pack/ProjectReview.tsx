import { useState } from "react";
import { Building2, BriefcaseBusiness, Layers3 } from "lucide-react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { projectFields, type Adoption } from "@contracts/knowledgePack";
import { reviewLabel, reviewRecord } from "@/components/knowledge-pack/reviewFields";

export type Scope = "customer" | "both" | "project";
type Key = typeof projectFields[number];
type Option = RouterOutputs["knowledgePack"]["projects"][number];
export type Workspace = {
  scope?: Scope;
  target?: Option;
  projectName?: string;
  instruction?: string;
  requestId?: string;
  changes?: Partial<Record<Key, string>>;
  evidence?: Partial<Record<Key, string>>;
  selected?: Key[];
  omitted?: string[];
  receipt?: { projectId: number | null; slug: string | null; count: number };
};
type Props = { value: Workspace; update: (patch: Workspace) => void; disabled: boolean };
const labels = { background: "项目背景", objective: "项目目标", scope: "项目范围", acceptance: "验收标准", currentSituation: "当前推进" };
const routes = [
  ["customer", "仅客户", "保存拜访，更新客户知识包", Building2],
  ["both", "客户＋项目", "新建或关联项目，共用本次资料", Layers3],
  ["project", "仅项目", "保留客户关系，更新项目概览", BriefcaseBusiness],
] as const;

export function ScopePicker({ value, update, disabled }: Props) {
  return <fieldset disabled={disabled} className="mb-5 min-w-0">
    <legend className="mb-2 text-sm font-semibold">生成范围</legend>
    <div className="grid gap-2 sm:grid-cols-3">{routes.map(([key, title, hint, Icon]) =>
      <button key={key} type="button" aria-pressed={(value.scope ?? "customer") === key}
        className="flex items-center gap-3 rounded-xl border bg-white p-4 text-left aria-pressed:border-[#ed1c24] aria-pressed:bg-red-50/60"
        onClick={() => update({ scope: key, target: undefined, projectName: "", requestId: undefined })}>
        <Icon className="size-5 shrink-0 text-primary"/><span><strong className="text-sm">{title}</strong>
        <span className="block text-xs text-zinc-500">{hint}</span></span>
      </button>)}</div>
  </fieldset>;
}

export function ProjectPicker({ value, update, disabled, groupId }: Props & { groupId: number | null }) {
  const query = trpc.knowledgePack.projects.useQuery(undefined, { retry: false, staleTime: 0 });
  const options = query.data?.filter(row => row.customerGroupId === groupId) ?? [];
  return <fieldset disabled={disabled} className="grid gap-2 rounded-lg bg-zinc-50 p-3 text-sm">
    <label>项目<select className="mt-1 block h-9 w-full rounded-md border bg-white px-2"
      value={value.target?.id ?? ""} onChange={event => {
        const target = options.find(row => row.id === Number(event.target.value));
        update({ target, projectName: target?.name ?? "" });
      }}><option value="">＋ 新建项目</option>
      {options.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>
    {query.isError && <p role="alert">{query.error.message}</p>}
    {value.target && !options.some(row => row.id === value.target?.id) &&
      <p role="alert">正在核对项目权限，若列表已变化请重新选择。</p>}
    {!value.target && <label>项目名称<input className="mt-1 block h-9 w-full rounded-md border bg-white px-2"
      value={value.projectName ?? ""} maxLength={200} placeholder="填写新项目名称"
      onChange={event => update({ projectName: event.target.value })}/></label>}
    <p className="text-xs text-zinc-500">仅列出该客户下可管理的项目。新项目由你负责，初始访问级别为受限。</p>
  </fieldset>;
}

export function projectSuggestions(raw: unknown, source: string, target?: Option): Workspace {
  const changes: Workspace["changes"] = {}, evidence: Workspace["evidence"] = {};
  const selected: Key[] = [];
  if (reviewRecord(raw)) for (const key of projectFields) {
    const item = raw[key];
    if (!reviewRecord(item) || typeof item.value !== "string" || !item.value.trim()) continue;
    changes[key] = item.value.trim();
    if (typeof item.quote === "string" && item.quote.trim() && source.includes(item.quote))
      evidence[key] = item.quote.slice(0, 500);
    if (!target?.[key] && evidence[key]) selected.push(key);
  }
  return { changes, evidence, selected, omitted: [] };
}

export function projectPayload(value: Workspace): Adoption["project"] {
  if (!value.selected?.length) return undefined;
  return {
    target: value.target ? { kind: "existing", id: value.target.id, version: value.target.version }
      : { kind: "new", name: value.projectName ?? "" },
    changes: Object.fromEntries(value.selected.map(key => [key, value.changes?.[key]?.trim()])),
    evidence: Object.fromEntries(value.selected.filter(key => value.evidence?.[key]).map(key => [key, value.evidence?.[key]])),
  };
}

export function ProjectReview({ value, update, disabled, customer, original }: Props & {
  customer: object; original: string;
}) {
  const [analysis, setAnalysis] = useState(false);
  const [clean, setClean] = useState(false);
  const selected = value.selected ?? [], omitted = value.omitted ?? [];
  const keys = Object.keys(customer);
  return <fieldset disabled={disabled} className="min-w-0 space-y-4 rounded-xl border bg-white p-5 text-sm">
    <div className="flex flex-wrap items-center gap-4">
      <button className="font-semibold aria-pressed:text-primary" aria-pressed={!analysis} onClick={() => setAnalysis(false)}>变更预览</button>
      <button className="font-semibold aria-pressed:text-primary" aria-pressed={analysis} onClick={() => setAnalysis(true)}>本次资料分析</button>
      <label className="ml-auto"><input type="checkbox" checked={clean} onChange={() => setClean(!clean)}/> 只看采纳后结果</label>
    </div>
    {analysis ? <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words">{original}</pre> : <>
      {keys.length > 0 && <div className="space-y-2"><h2 className="font-semibold">客户变化 · 选择要保存的内容</h2>
        <div className="flex flex-wrap gap-3">{keys.filter(k => !clean || !omitted.includes(k)).map(k =>
          <label key={k}><input type="checkbox" checked={!omitted.includes(k)} onChange={() =>
            update({ omitted: omitted.includes(k) ? omitted.filter(v => v !== k) : [...omitted, k] })}/> {reviewLabel(k)}</label>)}</div></div>}
      <h2 className="font-semibold">项目变化 · {value.projectName}</h2>
      <p className="text-xs text-zinc-500">已有内容或缺少可核对原文的建议需手动勾选。未选择的项目字段保持原值。</p>
      {projectFields.filter(k => !clean || selected.includes(k)).map(key =>
        <div key={key} className="grid gap-2 border-t pt-3 sm:grid-cols-[8rem_1fr]">
          <label className="font-medium"><input type="checkbox" checked={selected.includes(key)}
            onChange={() => update({ selected: selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key] })}/> {labels[key]}</label>
          <div className="min-w-0 space-y-1">
            {!clean && value.target?.[key] && <p className="whitespace-pre-wrap break-words text-zinc-500">当前值 · {value.target[key]}</p>}
            <textarea aria-label={labels[key]} value={value.changes?.[key] ?? ""} placeholder="暂无建议，可手动补充"
              className="w-full rounded-lg border bg-zinc-50 p-2" onChange={e => update({ changes: { ...value.changes, [key]: e.target.value } })}/>
            {!clean && value.evidence?.[key] && <blockquote className="border-l-2 pl-2 text-xs text-zinc-500">原文 · {value.evidence[key]}</blockquote>}
          </div>
        </div>)}
    </>}
  </fieldset>;
}
