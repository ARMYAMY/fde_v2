import { useState } from "react";
import { Link } from "react-router";
import { AlertCircle, ArrowUpRight, FolderKanban } from "lucide-react";
import type { ProjectDetail } from "@/components/project/fusion/catalog";

export function TeamStageBoard({ projects }: { projects: ProjectDetail[] }) {
  const [kind, setKind] = useState<"opportunity" | "project">("project");
  const [selectedStage, setSelectedStage] = useState<string | null>(null);
  const rows = projects.filter(d => d.project.businessType === kind);
  const groups = new Map<string, { name: string; color: string; rows: ProjectDetail[] }>();
  for (const detail of rows) {
    const key = detail.project.stageId == null ? "none" : String(detail.project.stageId);
    const group = groups.get(key) ?? { name: detail.stageName || "未设阶段", color: detail.stageColor || "#a1a1aa", rows: [] };
    group.rows.push(detail); groups.set(key, group);
  }
  const entries = [...groups.entries()];
  const visible = selectedStage && groups.has(selectedStage) ? entries.filter(([key]) => key === selectedStage) : entries;
  return <div className="min-w-0 p-4 sm:p-5">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="团队看板类型" className="inline-flex rounded-lg bg-zinc-100 p-1">
        {(["opportunity", "project"] as const).map(value => <button key={value} aria-pressed={kind === value} onClick={() => { setKind(value); setSelectedStage(null); }}
          className={"rounded-md px-4 py-1.5 text-xs font-medium " + (kind === value ? "bg-white text-red-600 shadow-sm" : "text-zinc-500")}>{value === "project" ? "项目" : "商机"}</button>)}
      </div>
      <p className="text-xs text-zinc-400">按已有阶段归类 · {rows.length} 个可见{kind === "project" ? "项目" : "商机"}</p>
    </div>
    {rows.length === 0 ? <div className="py-12 text-center"><FolderKanban className="mx-auto h-8 w-8 text-red-300" /><p className="mt-3 text-sm text-zinc-500">暂无符合条件的{kind === "project" ? "项目" : "商机"}</p></div>
      : <>
        <div aria-label="阶段分布" className="mb-4 flex min-w-0 flex-wrap gap-2">
          <button aria-pressed={!selectedStage} onClick={() => setSelectedStage(null)} className="rounded-lg border border-zinc-200 px-3 py-2 text-xs text-zinc-600">全部 {rows.length}</button>
          {entries.map(([key, group]) => <button key={key} aria-pressed={selectedStage === key} onClick={() => setSelectedStage(current => current === key ? null : key)}
            className={"inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs " + (selectedStage === key ? "border-red-200 bg-red-50 text-red-700" : "border-zinc-200 text-zinc-600")}>
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: group.color }} />{group.name}<span className="text-zinc-400">{group.rows.length}</span>
          </button>)}
        </div>
        <div className="flex min-w-0 gap-3 overflow-x-auto pb-2" aria-label="团队阶段看板">
          {visible.map(([key, group]) => <section key={key} className="min-w-[250px] max-w-[320px] flex-1 rounded-xl border border-zinc-100 bg-zinc-50 p-3">
            <h3 className="mb-3 flex items-center gap-2 text-xs font-medium text-zinc-600"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: group.color }} />{group.name}<span className="ml-auto text-zinc-400">{group.rows.length}</span></h3>
            <div className="space-y-2">{group.rows.map(detail => <Link key={detail.project.id} to={"/projects/" + detail.project.id} className="block rounded-lg border border-zinc-200 bg-white p-3 shadow-sm transition-shadow hover:shadow-md">
              <span className="flex items-start justify-between gap-2"><span className="min-w-0 break-words text-sm font-medium text-zinc-800">{detail.project.name}</span><ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" /></span>
              <span className="mt-2 block break-words text-xs text-zinc-400">{detail.customerName || "未关联客户"}</span>
              <span className="mt-3 block text-xs text-zinc-600">负责人 · {detail.ownerName || "待指定"}</span>
              {detail.project.isBlocked === 1 && <span className="mt-2 inline-flex items-center gap-1 text-xs text-red-600"><AlertCircle className="h-3 w-3" />项目受阻</span>}
            </Link>)}</div>
          </section>)}
        </div>
      </>}
  </div>;
}
