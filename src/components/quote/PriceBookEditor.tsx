import { useState } from "react";
import { createBusinessId } from "@/lib/businessId";
import { BUILDER_CATALOG_CATEGORY_LABEL, BUILDER_UNIT_LABEL, TAX_CATEGORY_META, type BuilderCatalogCategory, type BuilderUnit } from "@contracts/builder";
import type { PriceBookCatalogItem, PriceBookCatalogUnit, PriceBookRules, PriceBookLaborRole } from "@contracts/quote";
import { ChevronDown, Cloud, Package, Plus, Server, Trash2, Users, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";

type Props = {
  value: PriceBookRules;
  onChange: (value: PriceBookRules) => void;
  disabled?: boolean;
  onSave: () => void;
  canEdit?: boolean;
};

const inline = "h-9 w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 text-sm text-zinc-800 outline-none transition-colors hover:border-zinc-200 focus:border-red-300 focus:bg-white focus:ring-2 focus:ring-red-100";
const selectInline = "h-9 w-full min-w-0 cursor-pointer rounded-md border border-zinc-200 bg-white px-2 text-sm text-zinc-700 outline-none transition-colors focus:border-red-300 focus:ring-2 focus:ring-red-100";
/** 单位列像文本一样轻：hover 才出现边框，减少每行重复下拉的视觉噪音。 */
const selectQuiet = "h-9 w-full min-w-0 cursor-pointer rounded-md border border-transparent bg-transparent px-2 text-sm text-zinc-600 outline-none transition-colors hover:border-zinc-200 hover:bg-white focus:border-red-300 focus:bg-white focus:ring-2 focus:ring-red-100";
const field = "space-y-1 text-sm text-zinc-600";
/** 费率行统一栅格：桌面一行一条，移动端两列堆叠。 */
const rowGrid = "grid grid-cols-6 items-start gap-x-2 gap-y-1 px-3 py-2 sm:px-4 md:items-center md:gap-x-2.5 md:gap-y-0 md:px-5 md:py-1.5 md:grid-cols-[minmax(0,1fr)_6rem_7rem_7rem_4.75rem_6.5rem_2.25rem]";
const headGrid = "hidden items-center gap-2.5 border-y border-zinc-100 bg-zinc-50/70 px-5 py-1.5 text-[11px] text-zinc-500 md:grid md:grid-cols-[minmax(0,1fr)_6rem_7rem_7rem_4.75rem_6.5rem_2.25rem]";
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const pct = (value: number) => `${Math.round(value * 100) / 100}%`;

function marginOf(listPrice: number, costPrice?: number) {
  if (costPrice == null || listPrice <= 0) return null;
  return (listPrice - costPrice) / listPrice * 100;
}

/** 四个 Tab：人力与专家组 / 算力硬件与一体机组 / 云主机与 Token 流量组 / 自研软件 License 与差旅杂费组。 */
type TabKey = BuilderCatalogCategory;
const TABS: Array<{ key: TabKey; label: string; hint: string; icon: LucideIcon }> = [
  { key: "labor", label: BUILDER_CATALOG_CATEGORY_LABEL.labor.label, hint: "元/人天 或 元/人月；默认税目服务 6%", icon: Users },
  { key: "hardware", label: BUILDER_CATALOG_CATEGORY_LABEL.hardware.label, hint: "元/台 或 元/套；默认税目硬件代采 13%，适用 8% 硬件红线", icon: Server },
  { key: "cloud", label: BUILDER_CATALOG_CATEGORY_LABEL.cloud.label, hint: "元/月 或 元/年包；默认税目服务 6%", icon: Cloud },
  { key: "software_expense", label: BUILDER_CATALOG_CATEGORY_LABEL.software_expense.label, hint: "元/套、元/人天 或 元/次；自研软件默认 13% 并享即征即退", icon: Package },
];

const UNIT_OPTIONS = (Object.keys(BUILDER_UNIT_LABEL) as BuilderUnit[]).map(unit => ({ value: unit, label: BUILDER_UNIT_LABEL[unit].label }));
const TAX_OPTIONS = (["service_6", "hardware_13", "software_license_13", "tech_dev_0"] as const).map(value => ({
  value,
  label: `${TAX_CATEGORY_META[value].shortLabel} · ${TAX_CATEGORY_META[value].label}`,
}));

/** 价目表：四大类全口径条目 + 税费与红线集中在一个视图内，修改即预览毛利率。税费区默认收起为一行摘要，展开后调整。 */
export function PriceBookEditor({ value, onChange, disabled = false, onSave, canEdit = true }: Props) {
  const floor = value.projectSettings.marginFloorPercent;
  const hardwareFloor = value.projectSettings.hardwareMarginFloorPercent;
  const [tab, setTab] = useState<TabKey>("labor");
  const roles = value.laborRoles;
  const rates = roles.map(role => role.dailyRate);
  const roleRange = rates.length ? `${formatCents(Math.min(...rates) * 100)} – ${formatCents(Math.max(...rates) * 100)}` : "—";
  const catalogItems = value.catalogItems ?? [];
  const currentItems = catalogItems.filter(item => item.category === tab);
  const counts: Record<TabKey, number> = {
    labor: roles.length,
    hardware: catalogItems.filter(item => item.category === "hardware").length,
    cloud: catalogItems.filter(item => item.category === "cloud").length,
    software_expense: catalogItems.filter(item => item.category === "software_expense").length,
  };

  function updateRole(index: number, patch: Partial<PriceBookRules["laborRoles"][number]>) {
    onChange({ ...value, laborRoles: value.laborRoles.map((role, current) => current === index ? { ...role, ...patch } : role) });
  }
  function addRole() {
    const role: PriceBookLaborRole = { key: `role-${createBusinessId()}`, name: "新角色", dailyRate: 0, unit: "per_person_day", taxCategory: "service_6" };
    onChange({ ...value, laborRoles: [...value.laborRoles, role] });
  }
  function updateCatalogItem(target: PriceBookCatalogItem, patch: Partial<PriceBookCatalogItem>) {
    onChange({
      ...value,
      catalogItems: catalogItems.map(item => item.key === target.key ? { ...item, ...patch } : item),
    });
  }
  function addCatalogItem(category: Exclude<BuilderCatalogCategory, "labor">) {
    const defaultUnit: BuilderUnit = category === "hardware" ? "per_unit" : category === "cloud" ? "per_year" : "per_set";
    const defaultTax = category === "hardware" ? "hardware_13" : category === "software_expense" ? "software_license_13" : "service_6";
    const item: PriceBookCatalogItem = {
      key: `catalog-${createBusinessId()}`,
      name: category === "hardware" ? "新硬件条目" : category === "cloud" ? "新云资源条目" : "新软件/差旅条目",
      description: "",
      category,
      unit: defaultUnit,
      listPrice: 0,
      taxCategory: defaultTax,
    };
    onChange({ ...value, catalogItems: [...catalogItems, item] });
  }
  function removeCatalogItem(target: PriceBookCatalogItem) {
    onChange({ ...value, catalogItems: catalogItems.filter(item => item.key !== target.key) });
  }
  function updateSettings(patch: Partial<PriceBookRules["projectSettings"]>) {
    onChange({ ...value, projectSettings: { ...value.projectSettings, ...patch } });
  }

  const activeTab = TABS.find(entry => entry.key === tab) ?? TABS[0];

  return (
    <fieldset disabled={disabled || !canEdit} className="min-w-0 space-y-4">
      <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-white">
        <div role="tablist" aria-label="全口径价目表分组" className="flex flex-nowrap gap-1 overflow-x-auto border-b border-zinc-100 bg-zinc-50/70 px-3 py-2 sm:px-4 md:flex-wrap md:overflow-visible">
          {TABS.map(entry => {
            const selected = entry.key === tab;
            const Icon = entry.icon;
            return (
              <button
                key={entry.key}
                role="tab"
                type="button"
                aria-selected={selected}
                aria-label={`价目表分组 ${entry.label}`}
                onClick={() => setTab(entry.key)}
                className={cn(
                  "group inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors motion-reduce:transition-none xl:flex-1 xl:justify-center",
                  selected ? "bg-white text-zinc-900 shadow-[0_1px_2px_rgba(24,24,27,0.08)] ring-1 ring-zinc-200" : "text-zinc-500 hover:bg-white/70 hover:text-zinc-800"
                )}
              >
                <span aria-hidden className={cn("flex size-6 shrink-0 items-center justify-center rounded-md transition-colors", selected ? "bg-red-50 text-red-600" : "bg-white text-zinc-400 group-hover:text-zinc-600")}>
                  <Icon className="size-3.5" />
                </span>
                {entry.label}
                <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] tabular-nums", selected ? "bg-red-50 text-red-700" : "bg-zinc-100 text-zinc-500")}>{counts[entry.key]}</span>
              </button>
            );
          })}
        </div>

        {tab === "labor" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-5">
              <div>
                <h2 className="text-[15px] font-semibold text-zinc-900">人力与专家组 · 角色费率 <span className="ml-1.5 text-xs font-normal text-zinc-500">{roles.length} 个角色 · {roleRange} / 人天</span></h2>
                <p className="mt-0.5 text-xs leading-5 text-zinc-500">对外单价用于报价，内部成本只用于毛利核算；人月按 {value.projectSettings.daysPerMonth} 天/月折算，计价仍以人天为准。</p>
              </div>
              {canEdit && <Button size="sm" variant="outline" onClick={addRole} disabled={roles.length >= 100}><Plus className="size-3.5" />添加角色</Button>}
            </div>

            <div className={headGrid}>
              <span>角色 / 职级与职责</span><span>计价单位</span><span className="text-right">对外单价</span><span className="text-right">内部成本</span><span className="text-right">标准毛利率</span><span>默认税目</span><span className="sr-only">操作</span>
            </div>

            <div className="divide-y divide-zinc-100">
              {roles.map((role, index) => {
                const margin = marginOf(role.dailyRate, role.costDailyRate);
                const marginTone = margin == null ? "text-zinc-500" : margin < floor ? "text-rose-600" : "text-emerald-600";
                const monthly = role.unit === "per_person_month";
                return (
                  <div key={role.key} className={rowGrid}>
                    <div className="col-span-6 flex min-w-0 flex-col md:col-span-1 md:flex-row md:items-center md:gap-1.5">
                      <input aria-label={`第 ${index + 1} 个角色名称`} value={role.name} maxLength={120} onChange={event => updateRole(index, { name: event.target.value })} className={cn(inline, "font-medium md:w-[9.5rem] md:shrink-0")} />
                      <input aria-label={`第 ${index + 1} 个角色职责`} value={role.description ?? ""} maxLength={500} placeholder="职责（选填）" onChange={event => updateRole(index, { description: event.target.value })} className={cn(inline, "text-xs text-zinc-500 placeholder:text-zinc-300 md:h-7 md:flex-1")} />
                    </div>
                    <label className="col-span-2 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">计价单位</span>
                      <select aria-label={`第 ${index + 1} 个角色计价单位`} value={monthly ? "per_person_month" : "per_person_day"} onChange={event => updateRole(index, { unit: event.target.value as "per_person_day" | "per_person_month" })} className={selectQuiet}>
                        <option value="per_person_day">元/人天</option>
                        <option value="per_person_month">元/人月</option>
                      </select>
                    </label>
                    <label className="col-span-2 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">对外单价</span>
                      <input aria-label={`第 ${index + 1} 个角色对外单价`} type="number" min={0} step={100} value={role.dailyRate} onChange={event => updateRole(index, { dailyRate: clamp(Number(event.target.value) || 0, 0, 100_000_000) })} className={cn(inline, "text-right tabular-nums")} />
                    </label>
                    <label className="col-span-2 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">内部成本</span>
                      <input aria-label={`第 ${index + 1} 个角色内部成本`} type="number" min={0} step={100} value={role.costDailyRate ?? ""} placeholder="待填写" onChange={event => updateRole(index, { costDailyRate: event.target.value === "" ? undefined : clamp(Number(event.target.value) || 0, 0, 100_000_000) })} className={cn(inline, "text-right tabular-nums placeholder:text-zinc-300")} />
                    </label>
                    <div className="col-span-2 text-left md:col-span-1 md:text-right">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">标准毛利率</span>
                      <p className={cn("px-2 text-sm font-medium tabular-nums", marginTone)}>{margin == null ? "成本待填" : `${margin.toFixed(1)}%`}</p>
                    </div>
                    <label className="col-span-3 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">默认税目</span>
                      <select aria-label={`第 ${index + 1} 个角色默认税目`} value={role.taxCategory ?? "service_6"} onChange={event => updateRole(index, { taxCategory: event.target.value as PriceBookLaborRole["taxCategory"] })} className={cn(selectInline, "text-xs")}>
                        {TAX_OPTIONS.map(option => <option key={option.value} value={option.value}>{TAX_CATEGORY_META[option.value].shortLabel}</option>)}
                      </select>
                    </label>
                    {canEdit ? (
                      <Button variant="ghost" size="icon-sm" className="col-span-1 justify-self-end text-zinc-500 hover:bg-red-50 hover:text-red-600" aria-label={`删除第 ${index + 1} 个角色`} disabled={roles.length <= 1} onClick={() => onChange({ ...value, laborRoles: value.laborRoles.filter((_, current) => current !== index) })}><Trash2 className="size-3.5" /></Button>
                    ) : <span className="col-span-1 hidden md:block" />}
                    {monthly && (
                      <p className="col-span-6 px-2 text-[11px] tabular-nums text-zinc-500 md:col-span-6 md:col-start-3">人月展示价 ≈ {formatCents(Math.round(role.dailyRate * value.projectSettings.daysPerMonth * 100))}（{value.projectSettings.daysPerMonth} 天/月）</p>
                    )}
                  </div>
                );
              })}
              {roles.length === 0 && <p className="p-6 text-sm text-zinc-500">添加至少一个角色及对外单价，就可以开始估算报价。</p>}
            </div>
            {roles.some(role => role.costDailyRate == null) && <p className="border-t border-zinc-100 px-5 py-2 text-xs leading-5 text-amber-700">部分角色未填写内部成本，毛利与红线判断会显示为「待填」。</p>}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-5">
              <div>
                <h2 className="text-[15px] font-semibold text-zinc-900">{activeTab.label} <span className="ml-1.5 text-xs font-normal text-zinc-500">{currentItems.length} 条 · 报价页可一键插入</span></h2>
                <p className="mt-0.5 text-xs leading-5 text-zinc-500">{activeTab.hint}。对外报价与内部成本均为未税单价。</p>
              </div>
              {canEdit && (
                <Button size="sm" variant="outline" onClick={() => addCatalogItem(tab as Exclude<BuilderCatalogCategory, "labor">)} disabled={catalogItems.length >= 200}>
                  <Plus className="size-3.5" />添加条目
                </Button>
              )}
            </div>

            <div className={headGrid}>
              <span>条目名称与说明</span><span>计价单位</span><span className="text-right">对外报价</span><span className="text-right">内部成本</span><span className="text-right">标准毛利率</span><span>默认税目</span><span className="sr-only">操作</span>
            </div>

            <div className="divide-y divide-zinc-100">
              {currentItems.map(item => {
                const index = catalogItems.indexOf(item);
                const margin = marginOf(item.listPrice, item.costPrice);
                const overCost = item.costPrice != null && item.costPrice > item.listPrice;
                const tabFloor = TAX_CATEGORY_META[item.taxCategory].redlineBucket === "hardware" ? hardwareFloor : floor;
                const marginTone = margin == null ? "text-zinc-500" : margin < tabFloor ? "text-rose-600" : "text-emerald-600";
                return (
                  <div key={item.key} className={rowGrid}>
                    <div className="col-span-6 min-w-0 md:col-span-1">
                      <input aria-label={`第 ${index + 1} 个价目条目名称`} value={item.name} maxLength={120} onChange={event => updateCatalogItem(item, { name: event.target.value })} className={cn(inline, "font-medium")} />
                      <input aria-label={`第 ${index + 1} 个价目条目说明`} value={item.description ?? ""} maxLength={500} placeholder="规格与口径（选填）" onChange={event => updateCatalogItem(item, { description: event.target.value })} className={cn(inline, "mt-0.5 text-xs text-zinc-500 placeholder:text-zinc-300 md:h-7")} />
                    </div>
                    <label className="col-span-2 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">计价单位</span>
                      <select aria-label={`第 ${index + 1} 个价目条目计价单位`} value={item.unit} onChange={event => updateCatalogItem(item, { unit: event.target.value as PriceBookCatalogUnit })} className={selectQuiet}>
                        {UNIT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                    <label className="col-span-2 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">对外报价</span>
                      <input aria-label={`第 ${index + 1} 个价目条目对外报价`} type="number" min={0} step={100} value={item.listPrice} onChange={event => updateCatalogItem(item, { listPrice: clamp(Number(event.target.value) || 0, 0, 100_000_000) })} className={cn(inline, "text-right tabular-nums")} />
                    </label>
                    <label className="col-span-2 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">内部成本</span>
                      <input aria-label={`第 ${index + 1} 个价目条目内部成本`} type="number" min={0} step={100} value={item.costPrice ?? ""} placeholder="待填写" onChange={event => updateCatalogItem(item, { costPrice: event.target.value === "" ? undefined : clamp(Number(event.target.value) || 0, 0, 100_000_000) })} className={cn(inline, "text-right tabular-nums placeholder:text-zinc-300")} />
                    </label>
                    <div className="col-span-2 text-left md:col-span-1 md:text-right">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">标准毛利率</span>
                      <p className={cn("px-2 text-sm font-medium tabular-nums", marginTone)}>{margin == null ? "成本待填" : `${margin.toFixed(1)}%`}</p>
                      <p className="px-2 text-[10px] leading-3 text-zinc-400">红线 {tabFloor}%</p>
                    </div>
                    <label className="col-span-3 block w-full min-w-0 md:col-span-1">
                      <span className="mb-0.5 block px-2 text-[11px] text-zinc-500 md:hidden">默认税目</span>
                      <select aria-label={`第 ${index + 1} 个价目条目税目`} value={item.taxCategory} onChange={event => updateCatalogItem(item, { taxCategory: event.target.value as PriceBookCatalogItem["taxCategory"] })} className={cn(selectInline, "text-xs")}>
                        {TAX_OPTIONS.map(option => <option key={option.value} value={option.value}>{TAX_CATEGORY_META[option.value].shortLabel}</option>)}
                      </select>
                    </label>
                    {canEdit ? (
                      <Button variant="ghost" size="icon-sm" className="col-span-1 justify-self-end text-zinc-500 hover:bg-red-50 hover:text-red-600" aria-label={`删除第 ${index + 1} 个价目条目`} onClick={() => removeCatalogItem(item)}><Trash2 className="size-3.5" /></Button>
                    ) : <span className="col-span-1 hidden md:block" />}
                    {overCost && <p className="col-span-6 px-2 text-[11px] text-rose-600 md:col-span-6">内部成本高于对外报价，保存会被拦截，请先核对成本口径。</p>}
                  </div>
                );
              })}
              {currentItems.length === 0 && <p className="p-6 text-sm text-zinc-500">这一组还没有条目。添加后可在报价页一键插入报价明细。</p>}
            </div>
          </>
        )}
      </section>

      <details className="group rounded-2xl border border-zinc-200 bg-white">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 hover:bg-zinc-50/60 sm:px-5 [&::-webkit-details-marker]:hidden">
          <h2 className="text-sm font-semibold text-zinc-900">税费与核算参数</h2>
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-zinc-500">
            <span>服务 {pct(value.tax.rate * 100)}</span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span>硬件 {pct(value.projectSettings.hardwareTaxPercent)}</span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span>软件 {pct(value.projectSettings.softwareLicenseTaxPercent)}（退税后 {pct(value.projectSettings.softwareEffectiveTaxPercent)}）</span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span className="font-medium text-red-700">红线 服务/软件 {pct(floor)} · 硬件 {pct(hardwareFloor)}</span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span>人月 {value.projectSettings.daysPerMonth} 天</span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span>优惠 ≤{pct(value.discountPolicy.maxManualPercent)}，超 {pct(value.discountPolicy.approvalThresholdPercent)} 审批</span>
          </span>
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-zinc-500">
            <span className="group-open:hidden">展开调整</span>
            <span className="hidden group-open:inline">收起</span>
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
          </span>
        </summary>
        <div className="border-t border-zinc-100 px-4 pb-4 pt-3 sm:px-5">
          <p className="text-[11px] leading-5 text-zinc-500">服务/软件/硬件/技术开发四类税目分别计税；人月按工作日折算。单价均为未税金额。</p>
          <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <label className={field}><span>服务税率（%）</span><Input aria-label="服务税率" type="number" min={0} max={100} step={0.1} value={Math.round(value.tax.rate * 10000) / 100} onChange={event => onChange({ ...value, tax: { rate: clamp(Number(event.target.value) || 0, 0, 100) / 100 } })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>硬件代采税率（%）</span><Input aria-label="硬件代采税率" type="number" min={0} max={100} step={0.1} value={value.projectSettings.hardwareTaxPercent} onChange={event => updateSettings({ hardwareTaxPercent: clamp(Number(event.target.value) || 0, 0, 100) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>自研软件开票税率（%）</span><Input aria-label="自研软件开票税率" type="number" min={0} max={100} step={0.1} value={value.projectSettings.softwareLicenseTaxPercent} onChange={event => updateSettings({ softwareLicenseTaxPercent: clamp(Number(event.target.value) || 0, 0, 100) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>软件退税后实际税负（%）</span><Input aria-label="软件退税后实际税负" type="number" min={0} max={value.projectSettings.softwareLicenseTaxPercent} step={0.1} value={value.projectSettings.softwareEffectiveTaxPercent} onChange={event => updateSettings({ softwareEffectiveTaxPercent: clamp(Number(event.target.value) || 0, 0, value.projectSettings.softwareLicenseTaxPercent) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>附加税及印花税综合率（%）</span><Input aria-label="附加税及印花税综合率" type="number" min={0} max={100} step={0.01} value={value.projectSettings.surchargeAndStampPercent} onChange={event => updateSettings({ surchargeAndStampPercent: clamp(Number(event.target.value) || 0, 0, 100) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>免税技术开发印花税率（%）</span><Input aria-label="免税技术开发印花税率" type="number" min={0} max={value.projectSettings.surchargeAndStampPercent} step={0.01} value={value.projectSettings.stampDutyPercent} onChange={event => updateSettings({ stampDutyPercent: clamp(Number(event.target.value) || 0, 0, value.projectSettings.surchargeAndStampPercent) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>软件/服务毛利红线（%）</span><Input aria-label="毛利底线" type="number" min={0} max={100} step={0.1} value={floor} onChange={event => updateSettings({ marginFloorPercent: clamp(Number(event.target.value) || 0, 0, 100) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>硬件代采毛利红线（%）</span><Input aria-label="硬件毛利红线" type="number" min={0} max={100} step={0.1} value={hardwareFloor} onChange={event => updateSettings({ hardwareMarginFloorPercent: clamp(Number(event.target.value) || 0, 0, 100) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>人月折算工作日（天/月）</span><Input aria-label="人月折算天数" type="number" min={1} max={31} step={0.25} value={value.projectSettings.daysPerMonth} onChange={event => updateSettings({ daysPerMonth: clamp(Number(event.target.value) || 20, 1, 31) })} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>最多可优惠（%）</span><Input aria-label="最多可优惠" type="number" min={0} max={100} step={0.1} value={value.discountPolicy.maxManualPercent} onChange={event => { const maximum = clamp(Number(event.target.value) || 0, 0, 100); onChange({ ...value, discountPolicy: { maxManualPercent: maximum, approvalThresholdPercent: Math.min(maximum, value.discountPolicy.approvalThresholdPercent) } }); }} className="h-9 rounded-lg tabular-nums" /></label>
            <label className={field}><span>超过此优惠需审批（%）</span><Input aria-label="优惠审批阈值" type="number" min={0} max={value.discountPolicy.maxManualPercent} step={0.1} value={value.discountPolicy.approvalThresholdPercent} onChange={event => onChange({ ...value, discountPolicy: { ...value.discountPolicy, approvalThresholdPercent: clamp(Number(event.target.value) || 0, 0, value.discountPolicy.maxManualPercent) } })} className="h-9 rounded-lg tabular-nums" /></label>
          </div>
        </div>
      </details>

      <div className="z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white px-5 py-3.5 shadow-[0_8px_30px_-16px_rgba(0,0,0,0.22)]">
        <p className="text-xs leading-5 text-zinc-500">{canEdit ? "保存后生成新版本并立即用于新报价；历史报价保持原金额。" : "当前为只读视图，只有管理员可以修改费率。"}</p>
        {canEdit && <Button className="h-9 rounded-lg px-5" onClick={onSave} disabled={disabled}>{disabled ? "正在保存…" : "保存并启用"}</Button>}
      </div>
    </fieldset>
  );
}
