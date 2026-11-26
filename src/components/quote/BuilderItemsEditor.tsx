import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Copy, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { BUILDER_UNIT_LABEL, MAX_BUILDER_ITEMS, TAX_CATEGORY_META, isMoneyBasedItem, itemKindLabel, itemQuantity, type BuilderItem, type BuilderItemKind, type BuilderLineResult, type BuilderRole, type BuilderSummary, type BuilderTaxConfig } from "@contracts/builder";
import { Button } from "@/components/ui/button";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";

type Props = {
  summary: BuilderSummary;
  roles: BuilderRole[];
  taxConfig: BuilderTaxConfig;
  onUpdate: (id: string, patch: Partial<BuilderItem>, label?: string) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
};

const KINDS: Array<{ value: BuilderItemKind; label: string }> = [
  { value: "custom", label: "定制开发" },
  { value: "training", label: "企业培训" },
  { value: "outsourcing", label: "驻场服务" },
  { value: "hardware", label: "硬件采购" },
  { value: "supply", label: "按量计费" },
];
const KIND_BADGE = {
  custom: "bg-red-50 text-red-700",
  training: "bg-zinc-100 text-zinc-600",
  outsourcing: "bg-zinc-100 text-zinc-600",
  hardware: "bg-zinc-900/5 text-zinc-600",
  supply: "bg-sky-50 text-sky-700",
} satisfies Record<BuilderItemKind, string>;
/** 业态只留一个色点，文字标签只在窄屏出现，避免每行重复四个字。 */
const KIND_DOT: Record<BuilderItemKind, string> = {
  custom: "bg-red-500",
  training: "bg-zinc-400",
  outsourcing: "bg-zinc-300",
  hardware: "bg-zinc-600",
  supply: "bg-sky-500",
};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

type LineGroup = { key: string; label: string; lines: BuilderLineResult[] };

/**
 * 按负责角色归组：同一角色的人天/金额合成一行，点开才看子项。
 * 硬件与按量计费没有角色，按业态单独成组；未配角色的服务行落到「未分配角色」。
 */
function buildLineGroups(lines: BuilderLineResult[], roles: BuilderRole[]): LineGroup[] {
  const roleNames = new Map(roles.map(role => [role.id, role.name]));
  const groups = new Map<string, LineGroup>();
  for (const line of lines) {
    const item = line.item;
    const key = isMoneyBasedItem(item) ? `kind:${item.kind}` : item.roleId ? `role:${item.roleId}` : "role:unassigned";
    const label = isMoneyBasedItem(item)
      ? itemKindLabel(item)
      : item.roleId
        ? roleNames.get(item.roleId) ?? "未知角色"
        : "未分配角色";
    const group = groups.get(key) ?? { key, label, lines: [] };
    group.lines.push(line);
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

/** 面板内表单控件：保留可见边框（在折叠面板里需要明确的输入区）。 */
const inlineInput = "w-full min-w-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm text-zinc-800 outline-none transition-colors hover:border-red-300 focus:border-red-400 focus:ring-2 focus:ring-red-500";
/** 行内控件：默认无边框，看起来是文本；悬停才浮现浅底与描边，聚焦给红环。 */
const rowInput = "block w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 py-0 text-sm leading-5 text-zinc-800 outline-none transition-colors hover:border-zinc-200 hover:bg-white focus:border-red-400 focus:bg-white focus:ring-2 focus:ring-red-500/40";
const rowSelect = "block h-6 w-full min-w-0 cursor-pointer rounded-md border border-transparent bg-transparent px-1 text-xs text-zinc-600 outline-none transition-colors hover:border-zinc-200 hover:bg-white focus:border-red-400 focus:bg-white focus:ring-2 focus:ring-red-500/40";

/** 输入时保留用户正在输入的文本，失焦后再回到格式化值。 */
function DraftNumber({ value, onCommit, ariaLabel, step = 1, min = 0, max = 10_000, suffix, bare, className }: {
  value: number;
  onCommit: (value: number) => void;
  ariaLabel: string;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  /** 行内模式：无边框、右对齐加粗；面板模式保留输入框外观。 */
  bare?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className={cn("flex items-center gap-1", className)}>
      <input
        type="number"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={draft ?? String(value)}
        min={min}
        max={max}
        step={step}
        onFocus={event => setDraft(event.target.value)}
        onChange={event => {
          setDraft(event.target.value);
          if (event.target.value.trim() === "") return;
          const parsed = Number(event.target.value);
          if (Number.isFinite(parsed)) onCommit(clamp(parsed, min, max));
        }}
        onBlur={event => {
          // 非法输入回落到上一个合法值；低于 min 的输入按 0 提交，由「工作量不能为 0」拦截。
          setDraft(null);
          const parsed = Number(event.target.value);
          if (!event.target.value.trim() || !Number.isFinite(parsed)) return;
          if (parsed < min) onCommit(0);
        }}
        className={bare
          ? cn("w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 py-0 text-right text-sm leading-5 font-semibold tabular-nums text-zinc-900 outline-none transition-colors hover:border-zinc-200 hover:bg-white focus:border-red-400 focus:bg-white focus:ring-2 focus:ring-red-500/40", className)
          : cn(inlineInput, "text-right tabular-nums", className)}
      />
      {suffix && <span className="shrink-0 text-[11px] text-zinc-500">{suffix}</span>}
    </label>
  );
}

/** 单项应付比例：留空 = 跟随整单；输入期间保留原文，回车 / 失焦再提交，支持清空与小数。 */
function LineDiscountInput({ value, onCommit, ariaLabel }: { value: number | null; onCommit: (value: number | null) => void; ariaLabel: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value == null ? "" : String(Math.round(value * 10) / 10));

  function commit() {
    if (draft == null) return;
    const text = draft.trim();
    if (!text) {
      if (value != null) onCommit(null);
    } else {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) {
        const next = clamp(parsed, 0, 100);
        if (value == null || Math.abs(next - value) >= 0.05) onCommit(next);
      }
    }
    setDraft(null);
  }

  return (
    <input
      aria-label={ariaLabel}
      type="text"
      inputMode="decimal"
      value={shown}
      placeholder="跟随整单"
      onFocus={event => { setDraft(shown); event.currentTarget.select(); }}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        if (event.key === "Escape") setDraft(null);
      }}
      className="h-9 w-full rounded-lg border border-zinc-200 px-2 text-sm tabular-nums outline-none focus:border-zinc-400"
    />
  );
}

/** 分组表头：角色 + 项数 + 合计人天/金额/毛利，点整行展开子项。 */
function GroupTotal({ label, lines, open, onToggle }: { label: string; lines: BuilderLineResult[]; open: boolean; onToggle: () => void }) {
  const days = lines.reduce((total, line) => total + line.effortDays, 0);
  const revenueCents = lines.reduce((total, line) => total + line.revenueCents, 0);
  const costCents = lines.reduce((total, line) => total + line.costCents, 0);
  const marginPct = revenueCents > 0 ? (revenueCents - costCents) / revenueCents * 100 : 0;
  const missingCost = lines.some(line => line.missingCostRate);
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="block w-full px-3 py-2 text-left transition-colors hover:bg-zinc-50 motion-reduce:transition-none"
    >
      {/* 桌面：四列对齐表格；手机：角色独占一行，指标压到第二行，避免名称被挤没 */}
      <span className="hidden grid-cols-[minmax(0,1fr)_5rem_7rem_5rem] items-center gap-2 sm:grid">
        <span className="flex min-w-0 items-center gap-1.5">
          <ChevronRight className={cn("size-3.5 shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none", open && "rotate-90")} aria-hidden />
          <span className="truncate text-xs font-medium text-zinc-800">{label}<span className="ml-1.5 font-normal text-zinc-500">{lines.length} 项</span></span>
        </span>
        <span className="text-right text-xs tabular-nums text-zinc-600">{round(days)} 人天</span>
        <span className="text-right text-xs tabular-nums text-zinc-700">合计 {formatCents(revenueCents)}</span>
        <span className={cn("text-right text-xs font-medium tabular-nums", missingCost ? "text-zinc-500" : marginPct < 0 ? "text-red-700" : "text-zinc-800")}>{missingCost ? "成本待补全" : `${marginPct.toFixed(1)}%`}</span>
      </span>
      <span className="flex flex-col gap-0.5 sm:hidden">
        <span className="flex min-w-0 items-center gap-1.5">
          <ChevronRight className={cn("size-3.5 shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none", open && "rotate-90")} aria-hidden />
          <span className="truncate text-xs font-medium text-zinc-800">{label}</span>
          <span className="shrink-0 text-[10px] text-zinc-500">{lines.length} 项</span>
        </span>
        <span className="flex items-center gap-3 pl-5 text-[11px] tabular-nums text-zinc-500">
          <span>{round(days)} 人天</span>
          <span>合计 {formatCents(revenueCents)}</span>
          <span className={cn("font-medium", missingCost ? "text-zinc-500" : marginPct < 0 ? "text-red-700" : "text-zinc-700")}>{missingCost ? "成本待补全" : `${marginPct.toFixed(1)}%`}</span>
        </span>
      </span>
    </button>
  );
}

const round = (value: number) => Math.round(value * 100) / 100;

/** 密集表格：常用字段行内直接改，复杂字段按行展开；金额随输入实时重算。 */
export function BuilderItemsEditor({ summary, roles, taxConfig, onUpdate, onAdd, onRemove, onDuplicate, onMove }: Props) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [grouped, setGrouped] = useState(true);
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set());
  const totalDays = round(summary.lines.reduce((total, line) => total + line.effortDays, 0));
  const groups = buildLineGroups(summary.lines, roles);

  const toggleGroup = (key: string) => setOpenGroups(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const renderRow = (line: BuilderLineResult, index: number) => {
    const item = line.item;
    const open = expandedId === item.id;
    const unitPrice = round(line.listRevenueCents / 100);
    const overridden = item.priceOverride != null;
    const moneyBased = isMoneyBasedItem(item);
    const pricedByUnit = moneyBased && item.unitPrice != null;
    const quantity = itemQuantity(item);
    const unitShort = item.unit ? BUILDER_UNIT_LABEL[item.unit].short : "项";
    const marginTone = line.missingCostRate ? "text-zinc-500" : line.belowFloor ? "text-red-700" : "text-zinc-900";
    const discounted = item.discountPct != null && item.discountPct !== 100;
    const unitHint = moneyBased && (pricedByUnit || item.kind === "supply") ? `${unitShort} × 单价` : item.kind === "outsourcing" ? "人 · 月" : item.kind === "hardware" ? "采购金额 元" : "人天";

    return (
      <article key={item.id} aria-label={`报价项 ${item.name}`} className={cn("group border-b border-zinc-100/80 transition-colors last:border-b-0 hover:bg-zinc-50/60", open && "bg-zinc-50/70")}>
        <div className="grid grid-cols-2 items-start gap-x-3 gap-y-1.5 px-3 py-1.5 lg:grid-cols-[1.75rem_minmax(0,1fr)_9rem_5rem_7rem_5.25rem_4rem] lg:items-center lg:gap-2 lg:px-4">
          <div className="flex items-center gap-1.5 lg:block">
            <span aria-hidden title={itemKindLabel(item)} className={cn("mt-1.5 size-1.5 shrink-0 rounded-full lg:mx-auto lg:mt-0 lg:block", KIND_DOT[item.kind])} />
            <span className={cn("rounded-md px-1.5 py-0.5 text-[10px] font-medium lg:hidden", KIND_BADGE[item.kind])}>{itemKindLabel(item)}</span>
            <span className="text-[10px] tabular-nums text-zinc-300 lg:mt-0.5 lg:block lg:text-center">{String(index + 1).padStart(2, "0")}</span>
          </div>

          <div className="col-span-2 min-w-0 lg:col-span-1">
            <input
              aria-label={`第 ${index + 1} 项工作内容`}
              value={item.name}
              maxLength={200}
              onChange={event => onUpdate(item.id, { name: event.target.value }, "修改工作内容")}
              className={cn(rowInput, "font-medium")}
            />
            <textarea
              aria-label={`第 ${index + 1} 项交付说明`}
              value={item.note}
              maxLength={400}
              rows={1}
              placeholder="补充交付说明（可选）"
              onChange={event => { event.currentTarget.scrollTop = 0; onUpdate(item.id, { note: event.target.value }, "修改交付说明"); }}
              onFocus={event => { event.currentTarget.scrollTop = 0; }}
              onBlur={event => { event.currentTarget.scrollTop = 0; }}
              className="mt-0.5 block h-4 w-full min-w-0 resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1.5 py-0 text-[11px] leading-4 text-zinc-500 outline-none transition-colors placeholder:text-zinc-400 hover:border-zinc-200 hover:bg-white focus:border-red-400 focus:bg-white focus:ring-2 focus:ring-red-500/40"
            />
            {discounted && (
              <p className="mt-0.5 px-1.5 text-[10px] tabular-nums text-zinc-500">本项应付 {item.discountPct}% · 折后 {formatCents(line.revenueCents)}</p>
            )}
          </div>

          <div className="min-w-0">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">角色 / 税目</span>
            {moneyBased ? (
              <p className="px-1.5 text-xs leading-5 text-zinc-500">无需人力</p>
            ) : (
              <select aria-label={`第 ${index + 1} 项负责角色`} value={item.roleId} className={rowSelect} onChange={event => onUpdate(item.id, { roleId: event.target.value }, "调整负责角色")}>
                <option value="">选择角色</option>
                {roles.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
              </select>
            )}
            <select aria-label={`第 ${index + 1} 项税目`} value={item.taxCategory} className={cn(rowSelect, "text-[11px] text-zinc-500")} onChange={event => onUpdate(item.id, { taxCategory: event.target.value as BuilderItem["taxCategory"] }, "调整税目")}>
              <option value="service_6">服务 {taxConfig.serviceTaxPct}%</option>
              <option value="hardware_13">硬件 {taxConfig.hardwareTaxPct}%</option>
              <option value="software_license_13">软件退税 {taxConfig.softwareLicenseTaxPct}%</option>
              <option value="tech_dev_0">免税 0%</option>
            </select>
            {(item.taxCategory === "hardware_13" || item.taxCategory === "software_license_13") && (
              <p className="px-1.5 text-[10px] tabular-nums text-zinc-400">{TAX_CATEGORY_META[item.taxCategory].shortLabel} · 税额 {formatCents(line.taxCents)}</p>
            )}
          </div>

          <div className="min-w-0 text-right">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">工作量</span>
            {moneyBased && (pricedByUnit || item.kind === "supply") ? (
              <DraftNumber bare value={quantity} min={0} max={1_000_000} step={1} ariaLabel={`第 ${index + 1} 项数量`} onCommit={value => onUpdate(item.id, { quantity: value }, "调整数量")} />
            ) : item.kind === "outsourcing" ? (
              <div className="space-y-0.5">
                <DraftNumber bare value={item.headcount} min={0} max={1000} step={1} ariaLabel={`第 ${index + 1} 项驻场人数`} onCommit={value => onUpdate(item.id, { headcount: Math.trunc(value) }, "调整驻场人数")} />
                <DraftNumber bare value={item.months} min={0} max={120} step={0.25} ariaLabel={`第 ${index + 1} 项驻场月数`} onCommit={value => onUpdate(item.id, { months: value }, "调整驻场月数")} />
              </div>
            ) : item.kind === "hardware" ? (
              <DraftNumber bare value={item.extraCost} min={0} max={100_000_000} step={1000} ariaLabel={`第 ${index + 1} 项采购金额`} onCommit={value => onUpdate(item.id, { extraCost: value }, "调整采购金额")} />
            ) : (
              <DraftNumber bare value={item.days} min={0} max={10_000} step={0.5} ariaLabel={`第 ${index + 1} 项人天`} onCommit={value => onUpdate(item.id, { days: value }, "调整预估人天")} />
            )}
            <p className="px-1.5 text-[10px] text-zinc-400">{unitHint}</p>
            {item.kind === "hardware" && !pricedByUnit && item.extraCost === 0 && <p className="px-1.5 text-[10px] text-zinc-500">待补采购价</p>}
          </div>

          <div className="min-w-0 text-right">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">对外未税</span>
            {pricedByUnit ? (
              <>
                <DraftNumber bare value={round(item.unitPrice ?? 0)} min={0} max={100_000_000} step={100} ariaLabel={`第 ${index + 1} 项对外单价`} onCommit={value => onUpdate(item.id, { unitPrice: value }, "调整对外单价")} />
                <p className="px-1.5 text-[10px] tabular-nums text-zinc-400">小计 {formatCents(line.listRevenueCents)}</p>
              </>
            ) : (
              <>
                <DraftNumber
                  bare
                  value={unitPrice}
                  min={0}
                  max={100_000_000}
                  step={100}
                  ariaLabel={`第 ${index + 1} 项对外未税报价`}
                  onCommit={value => onUpdate(item.id, { priceOverride: value }, "调整对外报价")}
                />
                {discounted && <p className="px-1.5 text-[10px] tabular-nums text-zinc-400">折后 {formatCents(line.revenueCents)}</p>}
              </>
            )}
            {overridden && (
              <button type="button" onClick={() => onUpdate(item.id, { priceOverride: null }, "恢复按价目表报价")} className="whitespace-nowrap px-1.5 text-[10px] text-red-600 hover:underline">恢复按价目表</button>
            )}
          </div>

          <div className="text-right">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">毛利</span>
            {line.missingCostRate ? <p className="px-1.5 text-xs text-zinc-500">成本待补全</p> : (
              <>
                <p className={cn("px-1.5 text-[13px] font-semibold tabular-nums", marginTone)}>{line.marginPct.toFixed(1)}%</p>
                <p className="whitespace-nowrap px-1.5 text-[10px] tabular-nums text-zinc-400">成本 {formatCents(line.costCents)}</p>
              </>
            )}
          </div>

          <div className="col-span-2 flex items-center justify-end gap-0.5 lg:col-span-1 lg:border-l lg:border-zinc-100 lg:pl-1">
            <IconAction label={`第 ${index + 1} 项更多设置`} expanded={open} onClick={() => setExpandedId(open ? null : item.id)}><SlidersHorizontal className="size-3.5" /></IconAction>
            <IconAction label={`删除第 ${index + 1} 项`} danger onClick={() => onRemove(item.id)}><Trash2 className="size-3.5" /></IconAction>
            <span className="flex items-center gap-0.5 lg:hidden">
              <IconAction label={`上移第 ${index + 1} 项`} disabled={index === 0} onClick={() => onMove(item.id, -1)}><ArrowUp className="size-3.5" /></IconAction>
              <IconAction label={`下移第 ${index + 1} 项`} disabled={index === summary.lines.length - 1} onClick={() => onMove(item.id, 1)}><ArrowDown className="size-3.5" /></IconAction>
              <IconAction label={`复制第 ${index + 1} 项`} disabled={summary.lines.length >= MAX_BUILDER_ITEMS} onClick={() => onDuplicate(item.id)}><Copy className="size-3.5" /></IconAction>
            </span>
          </div>
        </div>

        {open && (
          <div className="mx-3 mb-3 rounded-xl border border-zinc-200 bg-white p-3.5 lg:mx-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-2.5">
              <p className="text-[11px] text-zinc-500">改服务类型、计价方式或单项折扣。</p>
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-zinc-500" disabled={index === 0} onClick={() => onMove(item.id, -1)}><ArrowUp className="size-3" />上移</Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-zinc-500" disabled={index === summary.lines.length - 1} onClick={() => onMove(item.id, 1)}><ArrowDown className="size-3" />下移</Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-zinc-500" disabled={summary.lines.length >= MAX_BUILDER_ITEMS} onClick={() => onDuplicate(item.id)}><Copy className="size-3" />复制</Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => onRemove(item.id)}><Trash2 className="size-3" />删除</Button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Field label="服务类型">
                <select aria-label={`第 ${index + 1} 项服务类型`} className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-2 text-sm text-zinc-700 outline-none focus:border-zinc-400" value={item.kind} onChange={event => {
                  const kind = event.target.value as BuilderItemKind;
                  const patch: Partial<BuilderItem> = { kind, taxCategory: kind === "hardware" ? "hardware_13" : item.taxCategory };
                  if (kind === "outsourcing") Object.assign(patch, { headcount: item.headcount || 1, months: item.months || 1, days: 0 });
                  if (kind === "hardware" || kind === "supply") Object.assign(patch, { days: 0, headcount: 0, months: 0, quantity: itemQuantity(item) });
                  if (kind === "supply") Object.assign(patch, { unit: item.unit ?? "per_unit", unitPrice: item.unitPrice ?? 0 });
                  if (kind === "custom" || kind === "training") Object.assign(patch, { days: item.days || 1, headcount: 0, months: 0, quantity: undefined, unit: undefined, unitPrice: null, unitCost: null });
                  onUpdate(item.id, patch, "调整服务类型");
                }}>{KINDS.map(kind => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select>
              </Field>
              {(item.kind === "custom" || item.kind === "training") && (
                <Field label="工作量系数" hint="覆盖复杂度或备课成本">
                  <DraftNumber value={item.factor} min={0.1} max={5} step={0.1} suffix="x" ariaLabel={`第 ${index + 1} 项工作量系数`} onCommit={value => onUpdate(item.id, { factor: value }, "调整工作量系数")} className="h-9 rounded-lg border border-zinc-200 px-2" />
                </Field>
              )}
              {item.kind === "supply" && (
                <Field label="计价单位" hint="按量计费行的单位">
                  <select aria-label={`第 ${index + 1} 项计价单位`} value={item.unit ?? "per_unit"} onChange={event => onUpdate(item.id, { unit: event.target.value as BuilderItem["unit"] }, "调整计价单位")} className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-2 text-sm text-zinc-700 outline-none focus:border-zinc-400">
                    {(Object.keys(BUILDER_UNIT_LABEL) as Array<keyof typeof BUILDER_UNIT_LABEL>).map(unit => <option key={unit} value={unit}>{BUILDER_UNIT_LABEL[unit].label}</option>)}
                  </select>
                </Field>
              )}
              {!moneyBased && (
                <Field label="附加费用（元）" hint="同时计入报价与成本">
                  <DraftNumber value={item.extraCost} min={0} max={100_000_000} step={100} suffix="元" ariaLabel={`第 ${index + 1} 项附加费用`} onCommit={value => onUpdate(item.id, { extraCost: value }, "调整附加费用")} className="h-9 rounded-lg border border-zinc-200 px-2" />
                </Field>
              )}
              <Field label="交付说明（完整）" hint="长文案在这里改">
                <textarea aria-label={`第 ${index + 1} 项完整交付说明`} value={item.note} maxLength={400} rows={3} onChange={event => onUpdate(item.id, { note: event.target.value }, "修改交付说明")} className={cn(inlineInput, "h-auto min-h-[4.5rem] resize-y text-xs leading-5 text-zinc-600")} />
              </Field>
              <Field label="本项应付比例（%）" hint="留空则跟随整单">
                <LineDiscountInput ariaLabel={`第 ${index + 1} 项应付比例`} value={item.discountPct} onCommit={next => onUpdate(item.id, { discountPct: next }, "调整单项折扣")} />
              </Field>
            </div>
            <p className="mt-3 text-[11px] leading-5 text-zinc-500">
              {pricedByUnit
                ? "按数量 × 单价计算对外报价；内部成本取价目表成本单价 × 数量，硬件类按 8% 红线校验。"
                : overridden
                  ? "当前按对外一口价报价，附加费用只计入内部成本。"
                  : item.kind === "hardware"
                    ? "采购金额按原价转售计入报价与内部成本。"
                    : "附加费用同时计入报价和内部成本；修改对外报价后按一口价计算。"}
            </p>
          </div>
        )}
      </article>
    );
  };

  return (
    <section aria-label="可编辑报价明细" className="overflow-hidden rounded-2xl border border-zinc-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <h2 className="text-sm font-semibold text-zinc-900">报价明细<span className="ml-2 text-xs font-normal text-zinc-500">{summary.lines.length} 项 · {totalDays} 人天</span></h2>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-500 transition-colors hover:text-zinc-700">
            <input type="checkbox" checked={grouped} onChange={event => setGrouped(event.target.checked)} className="size-3.5 rounded border-zinc-300 accent-zinc-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-200" />
            按角色分组
          </label>
          <Button variant="outline" size="sm" onClick={onAdd} disabled={summary.lines.length >= MAX_BUILDER_ITEMS}><Plus className="size-3.5" />添加一项</Button>
        </div>
      </div>

      {grouped ? (
        <div className="hidden items-center gap-2 border-t border-zinc-100 bg-zinc-50/40 px-3 py-1.5 text-[10px] text-zinc-400 lg:grid lg:grid-cols-[minmax(0,1fr)_5rem_7rem_5rem]">
          <span className="text-left">角色（点开看子项）</span><span className="text-right">工作量</span><span className="text-right">对外未税</span><span className="text-right">毛利</span>
        </div>
      ) : (
        <div className="hidden items-center gap-2 border-t border-zinc-100 bg-zinc-50/40 px-4 py-1.5 text-[10px] text-zinc-400 lg:grid lg:grid-cols-[1.75rem_minmax(0,1fr)_9rem_5rem_7rem_5.25rem_4rem]">
          <span aria-hidden className="text-center">#</span><span className="text-left">工作内容与交付物</span><span className="text-left">角色 / 税目</span><span className="text-right">工作量</span><span className="text-right">对外未税</span><span className="text-right">毛利</span><span className="sr-only">操作</span>
        </div>
      )}

      {grouped ? (
        <div className="space-y-2 p-3">
          {groups.map(group => {
            const open = openGroups.has(group.key);
            return (
              <div key={group.key} className={cn("overflow-hidden rounded-xl border transition-colors", open ? "border-zinc-300" : "border-zinc-200")}>
                <GroupTotal label={group.label} lines={group.lines} open={open} onToggle={() => toggleGroup(group.key)} />
                {/* 子项保留在 DOM（表单值不丢、可被读屏/自动化访问），收起时仅隐藏显示 */}
                <div className={cn("border-t border-zinc-100", !open && "hidden")}>{group.lines.map(line => renderRow(line, summary.lines.indexOf(line)))}</div>
              </div>
            );
          })}
        </div>
      ) : (
        <div>{summary.lines.map((line, index) => renderRow(line, index))}</div>
      )}
    </section>
  );
}

function IconAction({ children, label, onClick, disabled, danger, expanded }: { children: ReactNode; label: string; onClick: () => void; disabled?: boolean; danger?: boolean; expanded?: boolean }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} aria-expanded={expanded} title={label} disabled={disabled} onClick={onClick} className={cn("size-6 text-zinc-400 transition-colors group-hover:text-zinc-600", expanded && "bg-zinc-100 text-zinc-700", danger && "hover:bg-red-50 hover:text-red-600")}>
      {children}
    </Button>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1 text-xs text-zinc-500">
      <span className="block">{label}{hint && <span className="ml-1 text-[10px] text-zinc-500">{hint}</span>}</span>
      {children}
    </label>
  );
}
