import { useEffect, useMemo, useState } from "react";
import { History } from "lucide-react";
import {
  BUILDER_CATALOG_CATEGORY_LABEL,
  BUILDER_UNIT_LABEL,
  TAX_CATEGORY_META,
  type BuilderCatalogCategory,
} from "@contracts/builder";
import type { PriceBookRules } from "@contracts/quote";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { displayPriceBookName, formatCents, formatDateTime } from "@/lib/quote";
import { cn } from "@/lib/utils";

/** 价目表列表行：与 quote.catalogs.list 返回结构一致，只取历史查看需要的字段。 */
export type PriceBookHistoryRow = {
  id: number;
  name: string;
  version: number;
  status: string;
  note: string | null;
  createdAt: Date | null;
  activatedAt: Date | null;
  rulesJson: PriceBookRules;
};

type Props = {
  books: PriceBookHistoryRow[];
  activeBookId: number | null;
  canLoad: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 管理员把某个历史版本载入编辑器，作为新版本底稿。 */
  onLoadIntoEditor: (id: number) => void;
};

const pct = (value: number) => `${Math.round(value * 100) / 100}%`;
const CATEGORY_ORDER: BuilderCatalogCategory[] = ["hardware", "cloud", "software_expense"];

function marginOf(listPrice: number, costPrice?: number) {
  if (costPrice == null || listPrice <= 0) return null;
  return (listPrice - costPrice) / listPrice * 100;
}

function StatusBadge({ active }: { active: boolean }) {
  return (
    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-medium", active ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-500")}>
      {active ? "生效中" : "历史版本"}
    </span>
  );
}

/** 历史价目表：左侧列版本，右侧只读展示该版本的费率、标准价目与税费红线。价目表只增不改。 */
export function PriceBookHistoryDialog({ books, activeBookId, canLoad, open, onOpenChange, onLoadIntoEditor }: Props) {
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const latestHistorical = books.find(book => book.id !== activeBookId);
    setSelectedId((latestHistorical ?? books[0])?.id ?? null);
  }, [open, books, activeBookId]);

  const selected = useMemo(
    () => books.find(book => book.id === selectedId) ?? books[0] ?? null,
    [books, selectedId]
  );

  const rules = selected?.rulesJson;
  const roles = rules?.laborRoles ?? [];
  const items = rules?.catalogItems ?? [];
  const settings = rules?.projectSettings;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <DialogHeader className="border-b border-zinc-100 px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base">
            <History className="size-4 text-zinc-400" aria-hidden />
            历史版本
            <span className="text-xs font-normal text-zinc-500">共 {books.length} 份</span>
          </DialogTitle>
          <DialogDescription className="text-xs leading-5">
            价目表只增不改：每一份都保留启用当时的角色费率、标准价目与税费红线，历史报价继续按原版本计价。
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 md:grid-cols-[196px_minmax(0,1fr)]">
          <div className="flex gap-2 overflow-x-auto border-b border-zinc-100 p-3 md:block md:max-h-[56vh] md:space-y-1 md:overflow-y-auto md:border-b-0 md:border-r md:p-2">
            {books.map(book => {
              const current = selected?.id === book.id;
              return (
                <button
                  key={book.id}
                  type="button"
                  onClick={() => setSelectedId(book.id)}
                  aria-current={current ? "true" : undefined}
                  className={cn(
                    "shrink-0 rounded-lg px-3 py-2 text-left transition-colors md:w-full",
                    current ? "bg-red-50/70" : "hover:bg-zinc-50"
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className={cn("text-sm font-medium tabular-nums", current ? "text-red-700" : "text-zinc-800")}>v{book.version}</span>
                    <StatusBadge active={book.status === "active"} />
                  </span>
                  <span className="mt-0.5 block whitespace-nowrap text-[11px] text-zinc-500 md:whitespace-normal">
                    {book.activatedAt ? formatDateTime(book.activatedAt) : "未记录启用时间"}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="min-h-0 max-h-[44vh] overflow-y-auto px-5 py-4 md:max-h-[56vh]">
            {!selected || !rules ? (
              <p className="py-10 text-center text-sm text-zinc-500">还没有可查看的价目表版本。</p>
            ) : (
              <div className="space-y-5">
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-base font-semibold text-zinc-900">v{selected.version}</span>
                    <StatusBadge active={selected.status === "active"} />
                    <span className="text-xs text-zinc-500">
                      {selected.activatedAt ? `${formatDateTime(selected.activatedAt)} 启用` : "未记录启用时间"}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-zinc-500">
                    {displayPriceBookName(selected.name)} · {roles.length} 个角色 · {items.length} 条标准价目
                    {selected.createdAt ? ` · 创建于 ${formatDateTime(selected.createdAt)}` : ""}
                    {selected.note ? ` · ${selected.note}` : ""}
                  </p>
                </div>

                <section>
                  <h3 className="text-xs font-medium text-zinc-500">人力与专家费率</h3>
                  <div className="mt-1.5 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                    {roles.length === 0 ? (
                      <p className="px-3 py-3 text-xs text-zinc-500">这一版还没有配置角色费率。</p>
                    ) : roles.map(role => {
                      const cost = role.costDailyRate;
                      const margin = marginOf(role.dailyRate, cost);
                      return (
                        <div key={role.key} className="flex items-start justify-between gap-3 px-3 py-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-800">{role.name}</p>
                            {role.description && <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">{role.description}</p>}
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="text-sm tabular-nums text-zinc-900">
                              {formatCents(role.dailyRate * 100)}
                              <span className="ml-0.5 text-[11px] font-normal text-zinc-500">/人天</span>
                            </p>
                            <p className="mt-0.5 text-[11px] tabular-nums text-zinc-500">
                              {cost == null ? "成本待填" : `成本 ${formatCents(cost * 100)} · 毛利 ${margin == null ? "—" : `${margin.toFixed(1)}%`}`}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section>
                  <h3 className="text-xs font-medium text-zinc-500">标准价目</h3>
                  {items.length === 0 ? (
                    <p className="mt-1.5 rounded-lg border border-zinc-200 px-3 py-3 text-xs text-zinc-500">这一版还没有录入标准价目条目。</p>
                  ) : (
                    <div className="mt-1.5 space-y-2">
                      {CATEGORY_ORDER.map(category => {
                        const group = items.filter(item => item.category === category);
                        if (group.length === 0) return null;
                        return (
                          <div key={category} className="overflow-hidden rounded-lg border border-zinc-200">
                            <p className="bg-zinc-50/70 px-3 py-1.5 text-[11px] font-medium text-zinc-500">
                              {BUILDER_CATALOG_CATEGORY_LABEL[category].label}
                              <span className="ml-1 font-normal tabular-nums">{group.length}</span>
                            </p>
                            <div className="divide-y divide-zinc-100">
                              {group.map(item => (
                                <div key={item.key} className="flex items-start justify-between gap-3 px-3 py-2">
                                  <div className="min-w-0">
                                    <p className="text-sm text-zinc-800">{item.name}</p>
                                    <p className="mt-0.5 text-[11px] text-zinc-500">
                                      {TAX_CATEGORY_META[item.taxCategory]?.shortLabel ?? "税目未设置"}
                                      {item.costPrice == null ? "" : ` · 成本 ${formatCents(item.costPrice * 100)}`}
                                    </p>
                                  </div>
                                  <p className="shrink-0 text-sm tabular-nums text-zinc-900">
                                    {formatCents(item.listPrice * 100)}
                                    <span className="ml-0.5 text-[11px] font-normal text-zinc-500">/{BUILDER_UNIT_LABEL[item.unit]?.label.replace("元/", "") ?? "单位"}</span>
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {settings && (
                  <section>
                    <h3 className="text-xs font-medium text-zinc-500">税费与核算参数</h3>
                    <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg bg-zinc-50 px-3 py-2 text-[11px] leading-5 text-zinc-600">
                      {rules.tax?.rate != null && <span>服务 {pct(rules.tax.rate * 100)}</span>}
                      <span aria-hidden className="text-zinc-300">·</span>
                      <span>硬件 {pct(settings.hardwareTaxPercent)}</span>
                      <span aria-hidden className="text-zinc-300">·</span>
                      <span>软件 {pct(settings.softwareLicenseTaxPercent)}（退税后 {pct(settings.softwareEffectiveTaxPercent)}）</span>
                      <span aria-hidden className="text-zinc-300">·</span>
                      <span className="font-medium text-red-700">红线 服务/软件 {pct(settings.marginFloorPercent)} · 硬件 {pct(settings.hardwareMarginFloorPercent)}</span>
                      <span aria-hidden className="text-zinc-300">·</span>
                      <span>人月 {settings.daysPerMonth} 天</span>
                      {rules.discountPolicy && (
                        <>
                          <span aria-hidden className="text-zinc-300">·</span>
                          <span>优惠 ≤{pct(rules.discountPolicy.maxManualPercent)}，超 {pct(rules.discountPolicy.approvalThresholdPercent)} 审批</span>
                        </>
                      )}
                    </p>
                  </section>
                )}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="items-center justify-between gap-2 border-t border-zinc-100 px-5 py-3 sm:justify-between">
          <p className="text-[11px] leading-4 text-zinc-500">历史版本只读；基于旧版本保存会生成新版本。</p>
          <div className="flex w-full gap-2 sm:w-auto">
            <Button variant="outline" className="h-9 flex-1 sm:flex-none" onClick={() => onOpenChange(false)}>关闭</Button>
            {canLoad && selected && selected.status !== "active" && (
              <Button className="h-9 flex-1 sm:flex-none" onClick={() => onLoadIntoEditor(selected.id)}>以此为底稿</Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
