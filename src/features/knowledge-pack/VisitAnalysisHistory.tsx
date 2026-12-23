import { useId } from "react";
import { useSearchParams } from "react-router";
import { History } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";

const queryOptions = { staleTime: 0, gcTime: 0, retry: false, trpc: { abortOnUnmount: true } } as const;
const categories = [
  { category: "need", label: "新增需求" },
  { category: "attitude", label: "态度变化" },
  { category: "risk", label: "风险信号" },
  { category: "commitment", label: "拜访承诺" },
] as const;
const retryClass = "min-h-9 rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600";

export function VisitAnalysisHistory({ visitId }: { visitId: number }) {
  const { user } = useAuth();
  return user ? <HistoryList key={`${user.id}:${user.role}:${visitId}`} visitId={visitId} /> : null;
}

function HistoryList({ visitId }: { visitId: number }) {
  const id = useId();
  const [params, setParams] = useSearchParams();
  const value = params.get("analysis");
  const summaryId = params.getAll("analysis").length === 1 && value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const query = trpc.visitAnalysisHistory.list.useQuery({ visitId }, queryOptions);
  const versions = query.data ?? [];
  const selected = versions.find(version => version.summaryId === summaryId);

  function selectAnalysis(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set("analysis", value);
    else next.delete("analysis");
    setParams(next);
  }

  return <section className="min-w-0 space-y-4 rounded-xl border border-zinc-200 bg-white p-4 sm:p-5" aria-labelledby={`${id}-title`}>
    <header className="flex items-center gap-3">
      <span className="rounded-lg bg-red-50 p-2 text-red-600"><History aria-hidden="true" className="size-4" /></span>
      <h2 id={`${id}-title`} className="text-base font-semibold text-zinc-900">历史分析</h2>
    </header>
    {query.isLoading || query.isFetching ? <p className="text-sm text-zinc-500">正在读取历史分析…</p>
      : query.error ? <div className="space-y-2">
        <p role="alert" className="text-sm text-red-700">{query.error.message}</p>
        <button type="button" className={retryClass} onClick={() => void query.refetch()}>重新读取历史分析</button>
      </div> : !versions.length ? <p className="text-sm text-zinc-500">这次拜访暂无已保留的分析记录。</p> : <>
        <div className="space-y-2">
          <label htmlFor={`${id}-version`} className="block text-sm font-medium text-zinc-700">选择分析版本</label>
          <select id={`${id}-version`} value={selected?.summaryId ?? ""} onChange={event => selectAnalysis(event.target.value)}
            className="min-h-10 w-full min-w-0 max-w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600">
            <option value="">请选择分析版本</option>
            {versions.map(version => <option key={version.summaryId} value={version.summaryId}>
              分析版本 {version.analysisVersion} · 材料版本 {version.materialVersion}
            </option>)}
          </select>
        </div>
        {selected && <HistorySnapshot key={selected.summaryId} visitId={visitId} summaryId={selected.summaryId} />}
      </>}
    {!query.isFetching && !query.error && params.has("analysis") && !selected && <p role="alert" className="text-sm text-red-700">当前拜访下未找到所选分析，请重新选择。</p>}
  </section>;
}

function HistorySnapshot({ visitId, summaryId }: { visitId: number; summaryId: number }) {
  const query = trpc.visitAnalysisHistory.get.useQuery({ visitId, summaryId }, queryOptions);
  if (query.isLoading || query.isFetching) return <p className="text-sm text-zinc-500">正在读取所选分析…</p>;
  if (query.error) return <div className="space-y-2">
    <p role="alert" className="text-sm text-red-700">{query.error.message}</p>
    <button type="button" className={retryClass} onClick={() => void query.refetch()}>重新读取所选分析</button>
  </div>;
  const result = query.data;
  if (!result || result.visitId !== visitId || result.summaryId !== summaryId) return <p role="alert" className="text-sm text-red-700">未找到所选历史分析，请重新选择。</p>;

  return <section className="min-w-0 space-y-4 [overflow-wrap:anywhere]" aria-label="历史分析详情">
    <h3 className="text-sm font-semibold text-zinc-900">分析版本 {result.analysisVersion} · 材料版本 {result.materialVersion}</h3>
    <dl className="space-y-3 text-sm">
      <div><dt className="font-medium text-zinc-600">客户现状摘要</dt><dd className="mt-1 whitespace-pre-wrap text-zinc-800">{result.summary.customerSnapshot || "未记录"}</dd></div>
      <div><dt className="font-medium text-zinc-600">阶段建议</dt><dd className="mt-1 whitespace-pre-wrap text-zinc-800">{result.summary.stageSuggestion || "未记录"}</dd></div>
    </dl>
    {(result.delta || result.summary.opportunitySignals) && <details className="rounded-lg border border-zinc-200 p-3">
      <summary className="cursor-pointer text-sm font-medium text-zinc-700">查看当时的环比与商机信号</summary>
      <pre className="mt-3 whitespace-pre-wrap break-words text-xs leading-6 text-zinc-600">{JSON.stringify({ delta: result.delta, opportunitySignals: result.summary.opportunitySignals }, null, 2)}</pre>
    </details>}
    {categories.map(({ category, label }) => {
      const candidates = result.candidates.filter(candidate => candidate.category === category);
      return <section key={category} className="space-y-2">
        <h4 className="text-sm font-semibold text-zinc-800">{label}</h4>
        {candidates.length ? <ul role="list" className="space-y-3">
          {candidates.map(candidate => <li key={candidate.id} data-candidate-id={candidate.id} className="space-y-2 rounded-lg border border-zinc-200 p-3 text-sm">
            {candidate.category === "attitude" && <p className="font-medium text-zinc-700">{candidate.person}</p>}
            {candidate.category === "commitment" && <p className="text-xs text-zinc-600">{candidate.owner === "customer" ? "客户承诺" : "我方承诺"} · {candidate.dueDate ? `截止日期 ${candidate.dueDate}` : "未记录截止日期"}</p>}
            <p className="whitespace-pre-wrap text-zinc-800">{candidate.content}</p>
            {candidate.evidence ? <figure className="rounded-lg bg-zinc-50 p-3">
              <figcaption className="mb-1 text-xs text-zinc-600">原文引文 · 材料版本 {candidate.evidence.materialVersion}</figcaption>
              <blockquote className="whitespace-pre-wrap text-zinc-700">{candidate.evidence.quote}</blockquote>
            </figure> : <p className="text-xs text-zinc-500">此候选未记录可定位的原文引文。</p>}
          </li>)}
        </ul> : <p className="text-sm text-zinc-500">此版本未记录{label}候选。</p>}
      </section>;
    })}
  </section>;
}
