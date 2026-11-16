import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { BUILDER_UNIT_LABEL, KIND_LABEL, MAX_BUILDER_ITEMS, TAX_CATEGORY_META, isMoneyBasedItem, itemKindLabel, itemQuantity, type BuilderItem, type BuilderItemKind, type BuilderLineResult, type BuilderRole, type BuilderSummary, type BuilderTaxConfig } from "@contracts/builder";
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
const KIND_BADGE: Record<BuilderItemKind, string> = {
  custom: "bg-red-50 text-red-700",
  training: "bg-amber-50 text-amber-700",
  outsourcing: "bg-zinc-100 text-zinc-600",
  hardware: "bg-zinc-900/5 text-zinc-600",
  supply: "bg-sky-50 text-sky-700",
};
const GROUP_ORDER: BuilderItemKind[] = ["custom", "training", "outsourcing", "hardware", "supply"];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const inlineInput = "w-full min-w-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm text-zinc-800 outline-none transition-colors hover:border-red-300 focus:border-red-400 focus:ring-2 focus:ring-red-500";
const inlineSelect = "h-8 w-full min-w-0 cursor-pointer rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm text-zinc-600 outline-none transition-colors hover:border-red-300 focus:border-red-400 focus:ring-2 focus:ring-red-500";

/** 输入时保留用户正在输入的文本，失焦后再回到格式化值。 */
function DraftNumber({ value, onCommit, ariaLabel, step = 1, min = 0, max = 10_000, suffix, className }: {
  value: number;
  onCommit: (value: number) => void;
  ariaLabel: string;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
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
        className={cn(inlineInput, "text-right tabular-nums")}
      />
      {suffix && <span className="shrink-0 text-[11px] text-zinc-500">{suffix}</span>}
    </label>
  );
}

function GroupTotal({ label, lines, tone = "muted" }: { label: string; lines: BuilderLineResult[]; tone?: "muted" | "strong" }) {
  const days = lines.reduce((total, line) => total + line.effortDays, 0);
  const revenueCents = lines.reduce((total, line) => total + line.revenueCents, 0);
  const costCents = lines.reduce((total, line) => total + line.costCents, 0);
  const marginPct = revenueCents > 0 ? (revenueCents - costCents) / revenueCents * 100 : 0;
  const missingCost = lines.some(line => line.missingCostRate);
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)_5rem_7rem_5rem] items-center gap-3 rounded-lg px-3 py-2 text-xs sm:grid-cols-[minmax(0,1fr)_8rem_9rem_6rem]", tone === "strong" ? "border border-zinc-200 bg-zinc-100 font-medium text-zinc-800" : "bg-zinc-50 text-zinc-600")}>
      <p className="truncate font-medium">{label}<span className="ml-2 font-normal opacity-70">{lines.length} 项</span></p>
      <p className="text-right tabular-nums">{round(days)} 人天</p>
      <p className="text-right tabular-nums">合计 {formatCents(revenueCents)}</p>
      <p className={cn("text-right font-medium tabular-nums", missingCost ? "text-zinc-500" : tone === "muted" && (marginPct < 0 ? "text-rose-600" : "text-emerald-600"))}>{missingCost ? "成本待补全" : `${marginPct.toFixed(1)}%`}</p>
    </div>
  );
}

const round = (value: number) => Math.round(value * 100) / 100;

/** 密集表格：常用字段行内直接改，复杂字段按行展开；金额随输入实时重算。 */
export function BuilderItemsEditor({ summary, roles, taxConfig, onUpdate, onAdd, onRemove, onDuplicate, onMove }: Props) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [grouped, setGrouped] = useState(false);
  const totalDays = round(summary.lines.reduce((total, line) => total + line.effortDays, 0));

  const renderRow = (line: BuilderLineResult, index: number) => {
    const item = line.item;
    const open = expandedId === item.id;
    const unitPrice = round(line.listRevenueCents / 100);
    const overridden = item.priceOverride != null;
    const moneyBased = isMoneyBasedItem(item);
    const pricedByUnit = moneyBased && item.unitPrice != null;
    const quantity = itemQuantity(item);
    const unitShort = item.unit ? BUILDER_UNIT_LABEL[item.unit].short : "项";
    const marginTone = line.missingCostRate ? "text-zinc-500" : line.belowFloor ? "text-rose-600" : "text-emerald-600";

    return (
      <article key={item.id} aria-label={`报价项 ${item.name}`} className={cn("group border-b border-zinc-100 transition-colors last:border-b-0 hover:bg-zinc-50/50", open && "bg-zinc-50/70")}>
        <div className="grid grid-cols-2 items-start gap-x-3 gap-y-2 px-3 py-2.5 lg:grid-cols-[5.5rem_minmax(0,1fr)_8.5rem_7rem_8rem_5.5rem_8.75rem] lg:gap-2.5 lg:px-4">
          <div className="flex items-center gap-1.5 lg:block">
            <span title={itemKindLabel(item)} className={cn("line-clamp-2 max-w-full rounded-md px-2 py-0.5 text-[11px] leading-4 font-medium", KIND_BADGE[item.kind])}>{itemKindLabel(item)}</span>
            <span className="text-[10px] tabular-nums text-zinc-300 lg:mt-1 lg:block">{String(index + 1).padStart(2, "0")}</span>
          </div>

          <div className="col-span-2 min-w-0 lg:col-span-1">
            <input
              aria-label={`第 ${index + 1} 项工作内容`}
              value={item.name}
              maxLength={200}
              onChange={event => onUpdate(item.id, { name: event.target.value }, "修改工作内容")}
              className={cn(inlineInput, "font-medium")}
            />
            <textarea
              aria-label={`第 ${index + 1} 项交付说明`}
              value={item.note}
              maxLength={400}
              rows={2}
              placeholder="补充交付范围与说明（最多两行，更多内容在更多设置里查看）"
              onChange={event => { event.currentTarget.scrollTop = 0; onUpdate(item.id, { note: event.target.value }, "修改交付说明"); }}
              onFocus={event => { event.currentTarget.scrollTop = 0; }}
              onBlur={event => { event.currentTarget.scrollTop = 0; }}
              className={cn(inlineInput, "mt-1 line-clamp-2 resize-none overflow-hidden text-xs leading-5 text-zinc-500 placeholder:text-zinc-400")}
            />
            {item.discountPct != null && (
              <p className="mt-1 px-0.5 text-[11px] tabular-nums text-zinc-500">本项应付 {item.discountPct}%</p>
            )}
          </div>

          <div className="min-w-0">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">角色 / 税目</span>
            {moneyBased ? (
              <p className="px-1.5 py-1 text-sm text-zinc-500">无需人力</p>
            ) : (
              <select aria-label={`第 ${index + 1} 项负责角色`} value={item.roleId} className={inlineSelect} onChange={event => onUpdate(item.id, { roleId: event.target.value }, "调整负责角色")}>
                <option value="">选择角色</option>
                {roles.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
              </select>
            )}
            <select aria-label={`第 ${index + 1} 项税目`} value={item.taxCategory} className={cn(inlineSelect, "mt-0.5 text-xs text-zinc-500")} onChange={event => onUpdate(item.id, { taxCategory: event.target.value as BuilderItem["taxCategory"] }, "调整税目")}>
              <option value="service_6">服务 {taxConfig.serviceTaxPct}%</option>
              <option value="hardware_13">硬件 {taxConfig.hardwareTaxPct}%</option>
              <option value="software_license_13">软件退税 {taxConfig.softwareLicenseTaxPct}%</option>
              <option value="tech_dev_0">免税 0%</option>
            </select>
            {(item.taxCategory === "hardware_13" || item.taxCategory === "software_license_13") && (
              <p className="mt-0.5 px-1.5 text-[10px] tabular-nums text-zinc-400">{TAX_CATEGORY_META[item.taxCategory].shortLabel} · 税额 {formatCents(line.taxCents)}</p>
            )}
          </div>

          <div className="min-w-0 text-right">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">工作量</span>
            {moneyBased && (pricedByUnit || item.kind === "supply") ? (
              <DraftNumber value={quantity} min={0} max={1_000_000} step={1} ariaLabel={`第 ${index + 1} 项数量`} onCommit={value => onUpdate(item.id, { quantity: value }, "调整数量")} />
            ) : item.kind === "outsourcing" ? (
              <div className="space-y-1">
                <DraftNumber value={item.headcount} min={0} max={1000} step={1} ariaLabel={`第 ${index + 1} 项驻场人数`} onCommit={value => onUpdate(item.id, { headcount: Math.trunc(value) }, "调整驻场人数")} />
                <DraftNumber value={item.months} min={0} max={120} step={0.25} ariaLabel={`第 ${index + 1} 项驻场月数`} onCommit={value => onUpdate(item.id, { months: value }, "调整驻场月数")} />
              </div>
            ) : item.kind === "hardware" ? (
              <DraftNumber value={item.extraCost} min={0} max={100_000_000} step={1000} ariaLabel={`第 ${index + 1} 项采购金额`} onCommit={value => onUpdate(item.id, { extraCost: value }, "调整采购金额")} />
            ) : (
              <DraftNumber value={item.days} min={0} max={10_000} step={0.5} ariaLabel={`第 ${index + 1} 项人天`} onCommit={value => onUpdate(item.id, { days: value }, "调整预估人天")} />
            )}
            <p className="mt-0.5 px-1.5 text-[11px] text-zinc-500">{moneyBased && (pricedByUnit || item.kind === "supply") ? `${unitShort} × 单价` : item.kind === "outsourcing" ? "人 · 月" : item.kind === "hardware" ? "采购金额 元" : "人天"}</p>
            {item.kind === "hardware" && !pricedByUnit && item.extraCost === 0 && <p className="mt-0.5 px-1.5 text-[11px] text-amber-700">待补采购价</p>}
          </div>

          <div className="min-w-0 text-right">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">对外未税</span>
            {pricedByUnit ? (
              <>
                <DraftNumber value={round(item.unitPrice ?? 0)} min={0} max={100_000_000} step={100} ariaLabel={`第 ${index + 1} 项对外单价`} onCommit={value => onUpdate(item.id, { unitPrice: value }, "调整对外单价")} />
                <div className="flex items-center justify-end gap-2 px-1.5">
                  <p className="text-[11px] tabular-nums text-zinc-500">元/{unitShort} · 小计 {formatCents(line.listRevenueCents)}</p>
                  {overridden && (
                    <button type="button" onClick={() => onUpdate(item.id, { priceOverride: null }, "恢复按价目表报价")} className="text-[10px] text-red-600 hover:underline">恢复按价目表</button>
                  )}
                </div>
              </>
            ) : (
              <>
                <DraftNumber
                  value={unitPrice}
                  min={0}
                  max={100_000_000}
                  step={100}
                  ariaLabel={`第 ${index + 1} 项对外未税报价`}
                  onCommit={value => onUpdate(item.id, { priceOverride: value }, "调整对外报价")}
                />
                <div className="flex items-center justify-end gap-2 px-1.5">
                  <p className="text-[11px] tabular-nums text-zinc-500">元 · 折后 {formatCents(line.revenueCents)}</p>
                  {overridden && (
                    <button type="button" onClick={() => onUpdate(item.id, { priceOverride: null }, "恢复按价目表报价")} className="text-[10px] text-red-600 hover:underline">恢复按价目表</button>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="text-right">
            <span className="mb-0.5 block px-1.5 text-[11px] text-zinc-500 lg:hidden">毛利</span>
            {line.missingCostRate ? <p className="px-1.5 text-xs text-zinc-500">成本待补全</p> : (
              <>
                <p className={cn("px-1.5 text-sm font-semibold tabular-nums", marginTone)}>{line.marginPct.toFixed(1)}%</p>
                <p className="px-1.5 text-[11px] tabular-nums text-zinc-500">成本 {formatCents(line.costCents)}</p>
              </>
            )}
          </div>

          <div className="col-span-2 flex items-center justify-end gap-1 lg:col-span-1 lg:border-l lg:border-zinc-100 lg:pl-2">
            <IconAction label={`第 ${index + 1} 项更多设置`} expanded={open} onClick={() => setExpandedId(open ? null : item.id)}><SlidersHorizontal className="size-3.5" /></IconAction>
            <IconAction label={`上移第 ${index + 1} 项`} disabled={index === 0} onClick={() => onMove(item.id, -1)}><ArrowUp className="size-3.5" /></IconAction>
            <IconAction label={`下移第 ${index + 1} 项`} disabled={index === summary.lines.length - 1} onClick={() => onMove(item.id, 1)}><ArrowDown className="size-3.5" /></IconAction>
            <IconAction label={`复制第 ${index + 1} 项`} disabled={summary.lines.length >= MAX_BUILDER_ITEMS} onClick={() => onDuplicate(item.id)}><Copy className="size-3.5" /></IconAction>
            <IconAction label={`删除第 ${index + 1} 项`} danger onClick={() => onRemove(item.id)}><Trash2 className="size-3.5" /></IconAction>
          </div>
        </div>

        {open && (
          <div className="mx-3 mb-3 rounded-xl border border-zinc-200 bg-white p-3.5 lg:mx-4">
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
              <Field label="交付说明（完整）" hint="行内只显示两行，长文案在这里改">
                <textarea aria-label={`第 ${index + 1} 项完整交付说明`} value={item.note} maxLength={400} rows={3} onChange={event => onUpdate(item.id, { note: event.target.value }, "修改交付说明")} className={cn(inlineInput, "h-auto min-h-[4.5rem] resize-y text-xs leading-5 text-zinc-600")} />
              </Field>
              <Field label="本项应付比例（%）" hint="留空则跟随整单">
                <input aria-label={`第 ${index + 1} 项应付比例`} type="number" min={0} max={100} step={0.1} value={item.discountPct ?? ""} placeholder="跟随整单" onChange={event => onUpdate(item.id, { discountPct: event.target.value === "" ? null : clamp(Number(event.target.value) || 0, 0, 100) }, "调整单项折扣")} className="h-9 w-full rounded-lg border border-zinc-200 px-2 text-sm tabular-nums outline-none focus:border-zinc-400" />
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
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
        <div>
          <h2 className="text-base font-semibold text-zinc-900">报价明细 <span className="ml-1.5 text-sm font-normal text-zinc-500">{summary.lines.length} 项 · {totalDays} 人天</span></h2>
          <p className="mt-0.5 text-xs leading-5 text-zinc-500">名称、角色、数量、单价和对外报价都可以直接改，金额实时重算。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-xs text-zinc-600">
            <input type="checkbox" checked={grouped} onChange={event => setGrouped(event.target.checked)} className="rounded border-zinc-300 text-red-600 focus:ring-red-500" />
            按类别分组小计
          </label>
          <Button variant="outline" size="sm" onClick={onAdd} disabled={summary.lines.length >= MAX_BUILDER_ITEMS}><Plus className="size-3.5" />添加一项</Button>
        </div>
      </div>

      <div className="hidden items-center gap-2.5 border-y border-zinc-100 bg-zinc-50/70 px-4 py-2 text-[11px] text-zinc-500 lg:grid lg:grid-cols-[5.5rem_minmax(0,1fr)_8.5rem_7rem_8rem_5.5rem_8.75rem]">
        <span className="text-left">业态</span><span className="text-left">工作内容与交付物</span><span className="text-left">角色 / 税目</span><span className="text-right">工作量</span><span className="text-right">对外未税</span><span className="text-right">毛利</span><span className="sr-only">操作</span>
      </div>

      {grouped ? (
        <div className="space-y-3 p-3">
          {GROUP_ORDER.map(kind => {
            const lines = summary.lines.filter(line => line.item.kind === kind);
            if (!lines.length) return null;
            return (
              <div key={kind} className="overflow-hidden rounded-xl border border-zinc-200">
                {lines.map(line => renderRow(line, summary.lines.indexOf(line)))}
                <div className="border-t border-zinc-200 p-2"><GroupTotal label={`${KIND_LABEL[kind]}小计`} lines={lines} /></div>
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
    <Button variant="ghost" size="icon-sm" aria-label={label} aria-expanded={expanded} title={label} disabled={disabled} onClick={onClick} className={cn("size-6 text-zinc-500 transition-colors group-hover:text-zinc-600", expanded && "bg-zinc-100 text-zinc-700", danger && "hover:bg-red-50 hover:text-red-600")}>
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
