import type { ReactNode } from "react";

export function ProjectPageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500">
            已有功能
          </span>
          <h2 className="text-xl font-bold text-slate-900">{title}</h2>
        </div>
        <p className="mt-1 text-sm text-slate-500">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function ProjectMiniMetric({
  label,
  value,
  warn = false,
}: {
  label: string;
  value: string | number;
  warn?: boolean;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-400">{label}</p>
      <p
        className={`mt-1 text-xl font-black ${warn ? "text-amber-600" : "text-slate-900"}`}
      >
        {value}
      </p>
    </div>
  );
}

export function ProjectOriginBadge({ origin }: { origin?: string | null }) {
  const item = {
    manual: ["人工创建", "bg-slate-100 text-slate-600"],
    ai_confirmed: ["AI建议·人工确认", "bg-violet-100 text-violet-700"],
    system: ["系统生成", "bg-blue-100 text-blue-700"],
    github_sync: ["GitHub同步", "bg-slate-900 text-white"],
  }[origin ?? "manual"] ?? ["人工创建", "bg-slate-100 text-slate-600"];
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${item[1]}`}
    >
      {item[0]}
    </span>
  );
}
