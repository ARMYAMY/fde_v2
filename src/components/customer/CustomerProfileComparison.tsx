import type {
  CustomerProfileComparisonItem,
  CustomerProfileOldValue,
  CustomerProfileComparisonReason,
  CustomerProfileComparisonStatus,
  CustomerProfileComparisonValue,
} from "@contracts/customerProfileComparison";

const statusLabels: Record<CustomerProfileComparisonStatus, { label: string; className: string }> = {
  duplicate: { label: "重复", className: "bg-zinc-100 text-zinc-700" },
  supplement: { label: "补充", className: "bg-emerald-50 text-emerald-800" },
  conflict: { label: "冲突", className: "bg-red-50 text-red-800" },
  needs_review: { label: "待核对", className: "bg-amber-50 text-amber-800" },
  unavailable: { label: "暂无法比对", className: "bg-zinc-100 text-zinc-700" },
};

const comparisonNotes: Partial<Record<CustomerProfileComparisonReason, string>> = {
  additional_due_date: "候选补充了到期日。",
  different_due_dates: "到期日不同。",
  different_owners: "承诺方不同。",
  owner_match_uncertain: "另一承诺方有相同内容，请核对是否为同一行动。",
  different_content: "发现有关联的档案记录，请核对措辞和细节。",
  unclear_owner: "旧承诺方尚未核实，请核对原记录。",
  unclear_due_date: "到期日需要人工核对。",
  multiple_old_values: "发现多条可能相关的档案记录，请核对对应项。",
  unverified_old_value: "相关历史承诺的内容采纳来源尚未核实，请核对后再处理。",
};

const emptyArchiveLabels: Partial<Record<CustomerProfileComparisonReason, string>> = {
  empty_content: "候选内容为空，无法定位旧值",
  no_old_value: "无旧值",
  category_unmapped: "该类别尚未接入已确认档案",
  archive_unavailable: "无法取得已确认档案",
  unverified_old_value: "暂无已核实的旧值",
};

function ComparisonValue({ value }: { value: CustomerProfileComparisonValue | CustomerProfileOldValue["value"] }) {
  return (
    <div className="space-y-1 [overflow-wrap:anywhere]">
      <p className="whitespace-pre-wrap text-sm text-zinc-900">{value.content}</p>
      {value.category === "commitment" && (
        <p className="whitespace-pre-wrap text-xs text-zinc-600">
          {value.owner === "customer" ? "客户方" : value.owner === "us" ? "我方" : `承诺方待核实（${value.owner || "未记录"}）`} · 到期日 {value.dueDate === null ? "未记录" : value.dueDate.trim() ? value.dueDate : "空白值（待核对）"}
        </p>
      )}
      {value.category === "attitude" && <p className="text-xs text-zinc-600">{value.person}</p>}
    </div>
  );
}

export function CustomerProfileComparison({ item }: { item: CustomerProfileComparisonItem }) {
  const status = statusLabels[item.status];
  const note = comparisonNotes[item.reason];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.className}`}>
          {status.label}
        </span>
        {note && <p className="text-xs text-zinc-600">{note}</p>}
      </div>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-2">
        <div className="min-w-0 space-y-1 rounded-md border border-zinc-200 p-3">
          <dt className="text-xs font-medium text-zinc-600">AI 候选</dt>
          <dd><ComparisonValue value={item.newValue} /></dd>
        </div>
        <div className="min-w-0 space-y-1 rounded-md border border-zinc-200 bg-zinc-50 p-3">
          <dt className="text-xs font-medium text-zinc-600">已确认档案</dt>
          {item.oldValues.map(({ targetKey, value }) => (
            <dd key={targetKey}><ComparisonValue value={value} /></dd>
          ))}
          {item.oldValues.length === 0 && (
            <dd className="text-sm text-zinc-600">{emptyArchiveLabels[item.reason] ?? "暂无可显示的旧值"}</dd>
          )}
        </div>
      </dl>
    </div>
  );
}
