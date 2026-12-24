import "./workspace.css";
import { useState, type ReactNode } from "react";
import { Building2, BriefcaseBusiness, Layers3 } from "lucide-react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { projectFields } from "@contracts/knowledgePack";
import type { ProposedProjectItem } from "@contracts/knowledgePack";
import { ProjectItems } from "./ProjectItems";
import { reviewLabel, reviewRecord } from "@/components/knowledge-pack/reviewFields";

export type Scope = "customer" | "both" | "project";
type Key = typeof projectFields[number];
type Option = RouterOutputs["knowledgePack"]["projects"][number];
export type Workspace = {
  scope?: Scope;
  materials?:NonNullable<import("@contracts/knowledgePack").Adoption["materials"]>;
  originalNames?:string[];
  canArchive?:boolean;
  archive?:import("@contracts/knowledgePack").ArchiveSelection;
  target?: Option;
  projectName?: string;
  instruction?: string;
  supplement?: string;
  demo?: boolean;
  requestId?: string;
  changes?: Partial<Record<Key, string>>;
  evidence?: Partial<Record<Key, string>>;
  selected?: Key[];
  omitted?: string[];
  items?: (ProposedProjectItem & { selected:boolean })[];
  receipt?: { projectId: number | null; slug: string | null; customerCount: number; archiveCount?:number; projectCount:number };
};
type Props = { value: Workspace; update: (patch: Workspace) => void; disabled: boolean };
const labels = { background: "项目背景", objective: "项目目标", scope: "项目范围", acceptance: "验收标准", currentSituation: "当前推进" };
const routes = [
  ["customer", "仅客户", "保存拜访，更新客户知识包", Building2],
  ["both", "客户＋项目", "新建或关联项目，共用本次资料", Layers3],
  ["project", "仅项目", "保留客户关系，更新项目概览", BriefcaseBusiness],
] as const;

export function ScopePicker({ value, update, disabled }: Props) {
  return <fieldset disabled={disabled} className="kp-routes">
    <legend className="sr-only">生成范围</legend>
    <div className="kp-choices">{routes.map(([key, title, hint, Icon]) =>
      <button key={key} type="button" aria-pressed={(value.scope ?? "customer") === key}
        className="kp-choice"
        onClick={() => { if (key !== (value.scope ?? "customer")) update({ scope: key, materials:undefined, originalNames:undefined, target: undefined, projectName: "", requestId: undefined, selected: [], omitted: [], changes: {}, evidence: {}, items:[],demo:false }); }}>
        <Icon size={21}/><span><strong>{title}</strong>
        <small>{hint}</small></span><i aria-hidden="true"/>
      </button>)}</div>
  </fieldset>;
}

export function ProjectPicker({ value, update, disabled, groupId }: Props & { groupId: number | null }) {
  const query = trpc.knowledgePack.projects.useQuery(undefined, { retry: false, staleTime: 0 });
  const directory = trpc.customerGroup.directory.useQuery(undefined, {enabled: groupId != null, retry: false});
  const group = directory.data?.find(entry => entry.id === groupId);
  const options = query.data?.filter(row => row.customerGroupId === groupId) ?? [];
  return <fieldset disabled={disabled} className="grid gap-4 text-sm min-w-0">
    {groupId != null && (directory.isError
      ? <p role="alert">客户信息读取失败。<button type="button" className="kp-link"
          onClick={() => void directory.refetch()}>重新读取</button></p>
      : group && <aside className="rounded-lg border p-3 text-sm" aria-label="关联客户主档">
          <strong>{group.name}</strong> · {group.industry || "行业未填写"}
          {group.visits && <p>已登记 {group.visits.length} 次拜访</p>}
          {group.latestSummary && <details>
            <summary>最近一次已整理拜访摘要（单次记录）</summary>
            <p className="whitespace-pre-wrap break-words">{group.latestSummary}</p>
          </details>}
        </aside>)}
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

function AnalysisValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return <ol>{value.map((item, index) =>
    <li key={index}><AnalysisValue value={item}/></li>)}</ol>;
  if (reviewRecord(value)) return <dl>{Object.entries(value).map(([key, item]) =>
    <div key={key}><dt>{reviewLabel(key)}</dt><dd><AnalysisValue value={item}/></dd></div>)}</dl>;
  return <span>{typeof value === "boolean" ? (value ? "是" : "否") : String(value ?? "—")}</span>;
}

function Analysis({ original, source }: { original: string; source: string }) {
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(original.slice(original.indexOf("{"), original.lastIndexOf("}") + 1));
  } catch { snapshot = null; }
  const pack = reviewRecord(snapshot) ? snapshot : {};
  return <article className="kp-analysis kp-sheet">
    <h2>本次资料分析</h2>
    <p>以下是生成时的内容，不包含核对时的手工修改。</p>
    {Object.entries(pack).map(([key,item]) => <details key={key} open={key === "customer_summary"}>
      <summary>{key === "projectChanges" ? "项目建议" : reviewLabel(key)}</summary>
      {key === "projectChanges" && reviewRecord(item)
        ? projectFields.map(k => item[k] != null && <div key={k}><strong>{labels[k]}</strong><AnalysisValue value={item[k]}/></div>)
        : <AnalysisValue value={item}/>}
    </details>)}
    {!Object.keys(pack).length && <p>无法分组显示，请查看原始 AI 响应。</p>}
    {source && <details><summary>本次资料原文</summary><p className="whitespace-pre-wrap">{source}</p></details>}
  </article>;
}

export function ProjectReview({ value, update, disabled, customer, original, source = "", children }: Props & {
  customer: object; original: string; source?: string; children?: ReactNode;
}) {
  const [analysis, setAnalysis] = useState(false);
  const [clean, setClean] = useState(false);
  const [showCustomer, setShowCustomer] = useState(value.scope !== "both" && value.scope !== "project");
  const selected = value.selected ?? [], omitted = value.omitted ?? [];
  const keys = Object.keys(customer);
  const chosen = keys.filter(k => !omitted.includes(k));
  const available = projectFields.filter(k => value.changes?.[k]?.trim());
  const childCount = value.items?.filter(item=>item.selected).length ?? 0;
  const originalCount=value.materials?.refs.filter(ref=>ref.archiveOriginal).length ?? 0;
  const count = selected.length + chosen.length + childCount+originalCount;
  const all = showCustomer ? chosen.length === keys.length : available.every(k => selected.includes(k));
  const title = value.scope === "both" ? "变更预览" : showCustomer ? "客户变化" : "项目变化";
  return <div className="kp-review">
    <div className="kp-preview-tabs">
      <button type="button" aria-pressed={!analysis} onClick={() => setAnalysis(false)}>{title}</button>
      <button type="button" aria-pressed={analysis} onClick={() => setAnalysis(true)}>本次资料分析</button>
    </div>
    {analysis ? <Analysis original={original} source={source}/> : <>
      <fieldset className="kp-toolbar" disabled={disabled}>
        {value.scope === "both" && <div className="kp-toggle">
          <button type="button" aria-pressed={showCustomer} onClick={() => setShowCustomer(true)}>客户 {chosen.length}</button>
          <button type="button" aria-pressed={!showCustomer} onClick={() => setShowCustomer(false)}>项目 {selected.length + childCount + originalCount}</button>
        </div>}
        <span>已选 <strong>{count}</strong> 项{value.archive && " · 同步累计档案 "+value.archive.choices.length+" 项"}</span>
        <button type="button" className="kp-bulk" disabled={showCustomer ? !keys.length : !available.length}
          onClick={() => update(showCustomer ? { omitted: all ? keys : [] } : { selected: all ? [] : available })}>
          {all ? "取消全选" : "全选"}{!showCustomer && !!value.items?.length && "概览"}
        </button>
        <label><input type="checkbox" checked={clean} onChange={() => setClean(!clean)}/> 只看采纳后结果</label>
      </fieldset>
      {showCustomer ? <>
        {!clean && keys.length > 0 && <fieldset className="kp-customer-fields" disabled={disabled}>
          <legend>选择要写入本次拜访的内容</legend>
          {keys.map(k => <label key={k}>
            <input type="checkbox" checked={!omitted.includes(k)} onChange={() =>
              update({ omitted: omitted.includes(k) ? omitted.filter(v => v !== k) : [...omitted, k] })}/>
            {reviewLabel(k)}
          </label>)}
        </fieldset>}
        {clean ? <article className="kp-analysis kp-sheet">
          <h2>已选客户内容</h2>
          {chosen.length ? <AnalysisValue value={Object.fromEntries(Object.entries(customer).filter(([k]) => chosen.includes(k)))}/> : <p>尚未选择客户内容。</p>}
          {value.archive && <section><h3>同步到累计档案</h3>{value.archive.choices.map(c=><p key={c.key}>{c.value}</p>)}</section>}
        </article> : children}
      </> : <fieldset className="kp-sheet kp-project" disabled={disabled}>
        <h2>项目概览 · {value.projectName}</h2>
        {value.materials && <section><h3>原件入档 · {originalCount} 份</h3>
          {value.materials.refs.map((ref,index)=><label key={ref.sourceId} className="block break-all">
            {!clean && <input type="checkbox" checked={ref.archiveOriginal} disabled={!value.canArchive}
              onChange={()=>update({materials:{...value.materials!,refs:value.materials!.refs.map(row=>
                row===ref ? {...row,archiveOriginal:!row.archiveOriginal} : row)}})}/>}
            {value.originalNames?.[index] ?? "材料 "+(index+1)} · {ref.archiveOriginal?"保存到项目资料库":"仅引用正文"}
          </label>)}</section>}
        {!clean && <p>核对当前值与原文后再勾选。未勾选的字段保留原值。</p>}
        {projectFields.map(key => {
          const current = value.target?.[key] ?? "";
          const next = value.changes?.[key] ?? "";
          const checked = selected.includes(key);
          if (clean) return <div key={key}><strong>{labels[key]}</strong>
            <p className="whitespace-pre-wrap">{(checked ? next : current) || "—"}</p></div>;
          return <section key={key} data-selected={checked}>
            <label><input type="checkbox" checked={checked} onChange={() =>
              update({ selected: checked ? selected.filter(k => k !== key) : [...selected, key] })}/> {labels[key]}</label>
            <div>
              {current && <p>当前值 · {current}</p>}
              <textarea aria-label={labels[key]} value={next} placeholder="暂无建议，可手动补充"
                maxLength={key === "currentSituation" ? 5000 : 500}
                onChange={e => update({ changes: { ...value.changes, [key]: e.target.value } })}/>
              {value.evidence?.[key] && <blockquote>原文 · {value.evidence[key]}</blockquote>}
              {next && current && next !== current && <button type="button" className="kp-link"
                onClick={() => update({ selected: selected.filter(k => k !== key) })} disabled={!checked}>保留原值</button>}
            </div>
          </section>;
        })}
        {!!value.items?.length && <ProjectItems rows={value.items} projectId={value.target?.id}
          clean={clean} change={items=>update({items})}/>}
      </fieldset>}
    </>}
  </div>;
}
