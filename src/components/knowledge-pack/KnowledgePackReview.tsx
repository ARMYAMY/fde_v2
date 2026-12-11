import { useId, useState, type ReactNode } from "react";
import { Check, FileCheck2, PencilLine } from "lucide-react";
import { invalidReviewNumbers, replaceReviewField, reviewLabel, reviewOptions, reviewPathKey, reviewRecord, reviewSections, reviewSourcePath, type ReviewPath } from "./reviewFields";

interface Props {
  value: object;
  disabled: boolean;
  numberDrafts: Record<string, string>;
  draftSaved: boolean;
  onChange: (value: object, numberDrafts: Record<string, string>) => void;
}

const controlClass = "w-full min-w-0 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm leading-6 text-zinc-800 shadow-xs focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-100 disabled:bg-zinc-50 disabled:text-zinc-500";
const optionLabels: Record<string, string> = { high: "高", medium: "中", low: "低", normal: "普通", sales: "商务", technical: "技术", project_manager: "项目经理", customer_owner: "客户负责人", explicit: "明确需求", potential: "潜在机会", value_guidance: "价值引导", tech_explanation: "技术说明", risk_clarification: "风险澄清", objection_handling: "异议处理", next_step: "下一步行动" };

/** Edits the existing pack only. Source evidence stays read-only and no field is discarded. */
export function KnowledgePackReview({ value, disabled, numberDrafts, draftSaved, onChange }: Props) {
  const id = useId();
  const sections = reviewSections(value);
  const [selected, setSelected] = useState<string | null>(null);
  const active = sections.some(section => section.id === selected) ? selected : sections[0]?.id;

  function edit(path: ReviewPath, next: string | number | boolean) {
    onChange(replaceReviewField(value, path, next), numberDrafts);
  }

  function field(current: unknown, path: ReviewPath, title: string, level = 0): ReactNode {
    const key = reviewPathKey(path);
    const inputId = `${id}-${encodeURIComponent(key)}`;
    const label = path.map(part => typeof part === "number" ? `第 ${part + 1} 项` : reviewLabel(part)).join(" / ");
    if (reviewSourcePath(path) || level > 8) {
      return <div key={key} className="min-w-0 space-y-1 rounded-lg border border-zinc-100 bg-zinc-50 p-3">
        <p className="text-xs font-medium text-zinc-500">{title} · 保留原值</p>
        <pre className="whitespace-pre-wrap break-all text-xs leading-6 text-zinc-600">{typeof current === "string" ? current : JSON.stringify(current, null, 2)}</pre>
      </div>;
    }
    if (Array.isArray(current)) {
      return <fieldset key={key} className="min-w-0 space-y-3 rounded-xl border border-zinc-200 p-3 sm:p-4">
        <legend className="max-w-full break-all px-1 text-sm font-semibold text-zinc-800">{title}<span className="ml-2 font-normal text-zinc-400">{current.length} 项</span></legend>
        {current.length ? current.map((item, index) => field(item, [...path, index], `第 ${index + 1} 项`, level + 1))
          : <p className="text-sm text-zinc-400">本次未提取到相关内容。</p>}
      </fieldset>;
    }
    if (reviewRecord(current)) {
      return <fieldset key={key} className="min-w-0 space-y-3 rounded-xl border border-zinc-200 p-3 sm:p-4">
        <legend className="max-w-full break-all px-1 text-sm font-semibold text-zinc-800">{title}</legend>
        {Object.entries(current).length ? Object.entries(current).map(([name, item]) => field(item, [...path, name], reviewLabel(name), level + 1))
          : <p className="text-sm text-zinc-400">暂无字段。</p>}
      </fieldset>;
    }
    const options = typeof current === "string" ? reviewOptions(path) : null;
    return <div key={key} className="min-w-0 space-y-1.5">
      <label htmlFor={inputId} className="block break-all text-xs font-medium text-zinc-600">{title}</label>
      {typeof current === "string" ? options ? <select id={inputId} aria-label={label} value={current} disabled={disabled} onChange={event => edit(path, event.target.value)} className={controlClass}>
        {!options.includes(current) && <option value={current}>{current || "尚未填写"}（原值）</option>}
        {options.map(option => <option key={option} value={option}>{optionLabels[option] ?? option}</option>)}
      </select> : <textarea id={inputId} aria-label={label} value={current} disabled={disabled} rows={current.length > 150 ? 4 : 2} onChange={event => edit(path, event.target.value)} className={`${controlClass} resize-y`} />
        : typeof current === "boolean" ? <label className="inline-flex items-center gap-2 text-sm text-zinc-700"><input id={inputId} aria-label={label} type="checkbox" checked={current} disabled={disabled} onChange={event => edit(path, event.target.checked)} className="size-4 accent-[#ed1c24]" />{current ? "是" : "否"}</label>
          : typeof current === "number" ? <>
            <input id={inputId} aria-label={label} type="number" step="any" value={numberDrafts[key] ?? String(current)} disabled={disabled}
              aria-invalid={numberDrafts[key] !== undefined && invalidReviewNumbers({ [key]: numberDrafts[key] })}
              aria-describedby={numberDrafts[key] !== undefined && invalidReviewNumbers({ [key]: numberDrafts[key] }) ? `${inputId}-error` : undefined}
              onChange={event => {
                const draft = event.target.value;
                const drafts = { ...numberDrafts, [key]: draft };
                onChange(draft.trim() && Number.isFinite(Number(draft)) ? replaceReviewField(value, path, Number(draft)) : value, drafts);
              }} className={controlClass} />
            {numberDrafts[key] !== undefined && invalidReviewNumbers({ [key]: numberDrafts[key] }) && <p id={`${inputId}-error`} role="alert" className="text-xs text-red-600">请填写有效数字后再保存。</p>}
          </> : <p id={inputId} className="text-sm text-zinc-400">未提供，保存时保持为空。</p>}
    </div>;
  }

  return <section aria-label="知识包分类核对" className="min-w-0 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs">
    <header className="flex items-start gap-3 border-b border-zinc-100 p-4 sm:p-5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600"><FileCheck2 className="size-5" /></span>
      <div className="min-w-0"><h2 className="text-base font-semibold text-zinc-900">核对本次知识包</h2>
        <p className="mt-1 text-xs leading-5 text-zinc-500">按分类查看并修改内容，确认后保存本次拜访知识包。来源依据保留原值。</p>
        <p className="mt-1 text-xs leading-5 text-zinc-500">客户累积档案的比对和逐项入档尚未开放。</p></div>
    </header>
    <div role="tablist" aria-label="知识包内容分类" className="flex flex-wrap gap-2 border-b border-zinc-100 bg-zinc-50/70 p-3 sm:px-5">
      {sections.map(section => <button key={section.id} id={`${id}-tab-${section.id}`} type="button" role="tab"
        aria-selected={active === section.id} aria-controls={`${id}-panel-${section.id}`} tabIndex={active === section.id ? 0 : -1}
        onClick={() => setSelected(section.id)}
        onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault(); const index = sections.findIndex(item => item.id === section.id);
          const next = event.key === "Home" ? sections[0] : event.key === "End" ? sections.at(-1) : sections[(index + (event.key === "ArrowRight" ? 1 : -1) + sections.length) % sections.length];
          if (next) { setSelected(next.id); document.getElementById(`${id}-tab-${next.id}`)?.focus(); }
        }}
        className={`min-h-9 max-w-full rounded-lg px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 ${active === section.id ? "bg-[#ed1c24] text-white shadow-xs" : "bg-white text-zinc-600 hover:bg-zinc-100"}`}>
        {section.label}
      </button>)}
    </div>
    {!sections.length && <p className="p-5 text-sm text-zinc-500">本次返回了空的知识包，请重新整理后再核对。</p>}
    {sections.map(section => <div key={section.id} id={`${id}-panel-${section.id}`} role="tabpanel" aria-labelledby={`${id}-tab-${section.id}`} hidden={active !== section.id} className="min-w-0 space-y-4 p-4 sm:p-5">
      {section.keys.map(key => field((value as Record<string, unknown>)[key], [key], reviewLabel(key)))}
    </div>)}
    <footer className="flex flex-wrap gap-3 border-t border-zinc-100 p-4 text-xs text-zinc-500 sm:px-5">
      <span className="inline-flex items-center gap-1"><PencilLine className="size-3.5" />{draftSaved ? "修改随当前草稿保留" : "本页修改尚未写入浏览器草稿"}</span>
      <span className="inline-flex items-center gap-1"><Check className="size-3.5" />保存前请核实 AI 建议</span>
    </footer>
  </section>;
}
