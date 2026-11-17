import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import { clientQuoteLines, type ClientQuoteLine, type PresentationMode } from "@contracts/quoteExport";
import { formatCentsInChinese } from "@contracts/money";
import { formatDocDate } from "@/lib/quote";
import { cn } from "@/lib/utils";
import { DualBrandMark } from "@/components/quote/QuoteBrand";
import { formatPercentValue, formatQuoteMoney } from "./quoteMoney";
import { DEFAULT_SHEET_COMPANY, type SheetCompanyProfile } from "./quoteSheetCompany";
export type { SheetCompanyProfile };

type DocumentQuote = {
  quoteNo: string;
  title: string;
  customerName: string;
  ownerName?: string | null;
  ownerUsername?: string | null;
  createdAt?: Date | string | number | null;
};

/** 单价仅展示：由服务端快照 amount/quantity 推算，四舍五入到分，不参与计算。金额统一带 ¥ 与两位小数。 */
function unitPriceText(line: ClientQuoteLine): string {
  if (line.informational || line.quantity <= 0) return "—";
  return formatQuoteMoney(Math.round(line.amountCents / line.quantity));
}

/**
 * 明细第二行小字：只展示该条目的交付物说明（note）。
 * 以前这里渲染的是内部成本分类词（人力 / 税），不允许出现在客户报价单上；
 * 条目没有填说明时整行隐藏，不回退成任何内部分类词。
 */
function deliverableNoteResolver(breakdown: QuoteBreakdown | null): (line: ClientQuoteLine) => string | null {
  const mixedItems = breakdown?.config.mode === "project" ? breakdown.config.mixedItems ?? [] : [];
  return line => {
    const itemId = line.sourceItemId ?? (line.key.startsWith("mixed-") ? line.key.slice("mixed-".length) : null);
    if (!itemId) return null;
    const note = mixedItems.find(item => item.id === itemId)?.note?.trim();
    return note ? note : null;
  };
}

/** 增值税税率标签：由快照的未税小计与税额反推，只用于展示（6% / 13%）。 */
function taxRateLabel(taxCents: number, subtotalCents: number): string {
  if (subtotalCents <= 0 || taxCents <= 0) return "";
  return formatPercentValue((taxCents / subtotalCents) * 100);
}

type DocumentRevision = {
  revisionNo: number;
  priceBookVersion: number;
  breakdownJson: QuoteBreakdown;
};

/** 系统级公司（乙方）单一事实来源：调用方经 quote.companyProfile.get 注入；缺省回落 DEFAULT_SHEET_COMPANY。 */

type Props = {
  quote: DocumentQuote;
  revision: DocumentRevision | null;
  presentation?: QuotePresentation | null;
  presentationMode?: PresentationMode;
  company?: SheetCompanyProfile;
  /** 纸张样式（预览弹窗里使用）；详情页直接嵌在卡片内时关闭 */
  paper?: boolean;
  className?: string;
};

/** 单据栏目名：小号字、宽字距、深灰，不与正文抢层级。 */
function FieldLabel({ children, className }: { children: string; className?: string }) {
  return (
    <span className={cn("quote-doc-muted text-[10px] font-medium tracking-[0.16em] text-zinc-500", className)}>
      {children}
    </span>
  );
}

/** 抬头右上角的元信息行：标签右对齐、值深色等宽数字。 */
function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-zinc-200 pb-1.5 last:border-0 last:pb-0">
      <span className="shrink-0 text-[11px] text-zinc-500">{label}</span>
      <span className={cn("truncate text-[11.5px] font-medium text-zinc-800", mono && "font-mono text-[11px]")}>
        {value}
      </span>
    </div>
  );
}

function AmountRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className={cn("text-[12px]", strong ? "font-medium text-zinc-800" : "text-zinc-600")}>{label}</span>
      <span className={cn("tabular-nums", strong ? "text-[13px] font-semibold text-zinc-900" : "text-[12px] text-zinc-700")}>
        {value}
      </span>
    </div>
  );
}

/**
 * 签署区单栏：甲乙方完全对称——标题行 + 说明行，然后固定 3 行（授权代表 / 联系电话·邮箱 / 签署日期）。
 * 之前甲方只有 2 行、乙方 4 行，视觉上是上下错位的；现在两栏结构与行数一致。
 * 乙方区域右下叠加半透明矢量红色印章水印（.quote-seal 同时用于打印/PDF 快照）。
 */
function SignatureBlock({
  party,
  note,
  representative,
  contact,
  seal,
}: {
  party: string;
  note: string;
  representative?: string | null;
  contact?: string | null;
  seal?: boolean;
}) {
  const signatureLine = (label: string, value?: string | null) => (
    <div className="flex items-baseline gap-2 text-[12px] text-zinc-700">
      <span className="w-[84px] shrink-0 whitespace-nowrap text-zinc-500">{label}</span>
      <span className={cn("min-w-0 flex-1 truncate border-b border-zinc-300 pb-1", value ? "font-medium text-zinc-900" : "text-zinc-300")}>
        {value || "\u00a0"}
      </span>
    </div>
  );
  return (
    <div className="relative flex flex-col">
      <p className="border-b border-zinc-200 pb-2 text-[12.5px] font-semibold tracking-[0.04em] text-zinc-900">{party}</p>
      <p className="mt-1.5 min-h-[2.5rem] text-[11px] leading-5 text-zinc-500">{note}</p>
      <div className="mt-4 space-y-4">
        {signatureLine("授权代表", representative)}
        {signatureLine("联系电话/邮箱", contact)}
        <div className="flex items-baseline gap-2 text-[12px] text-zinc-700">
          <span className="w-[84px] shrink-0 whitespace-nowrap text-zinc-500">签署日期</span>
          <span className="min-w-0 flex-1 border-b border-zinc-300 pb-1 text-center text-[11px] text-zinc-400">
            年&nbsp;&nbsp;&nbsp;月&nbsp;&nbsp;&nbsp;日
          </span>
        </div>
      </div>
      {seal && <QuoteSealWatermark />}
    </div>
  );
}

/** 乙方电子印章水印：纯矢量 SVG，不依赖图片资源，打印与 PDF 快照颜色由 .quote-seal 保留。 */
function QuoteSealWatermark() {
  return (
    <svg
      className="quote-seal pointer-events-none absolute -bottom-2 right-0 h-24 w-24 -rotate-6 select-none text-[#c8102e] opacity-80"
      viewBox="0 0 120 120"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="60" cy="60" r="45" fill="none" stroke="currentColor" strokeWidth="0.8" opacity="0.65" />
      <path
        d="M60 31 L63.39 39.18 L72.79 39.86 L64.95 45.61 L70 50.87 L60 49.2 L51.89 56.05 L55.05 45.61 L47.21 39.86 L56.61 39.18 Z"
        fill="currentColor"
        opacity="0.9"
      />
      <text x="60" y="79" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor" letterSpacing="1.4">神州鲲泰</text>
      <text x="60" y="93" textAnchor="middle" fontSize="9" fill="currentColor" letterSpacing="0.8">报价专用章</text>
    </svg>
  );
}

/**
 * 正式报价单版式 v2：品牌抬头、编号元信息、紧凑明细表、灰底红条合计、条款、对称签署区。
 * 红色仅用于抬头分隔线、价税合计数字与印章；对比克制。
 * 详情页、预览弹窗与打印共用同一份组件，保证所见即所得。
 */
export function QuoteSheetDocument({
  quote,
  revision,
  presentation,
  presentationMode = "value_pack",
  paper = false,
  className,
  company = DEFAULT_SHEET_COMPANY,
}: Props) {
  const breakdown = revision?.breakdownJson ?? null;
  // 增值税只允许出现在表格下方汇总卡：客户报价单不得把「服务 6% 增值税」当成明细行。
  const lines = (breakdown ? clientQuoteLines(breakdown, presentationMode) : [])
    .filter(line => line.category !== "tax");
  const noteFor = deliverableNoteResolver(breakdown);
  const totals = breakdown?.totals;
  const isProject = breakdown?.config.mode === "project";
  const totalCents = totals?.totalCents ?? 0;
  const taxLabel = totals ? taxRateLabel(totals.taxCents, totals.subtotalCents) : "";
  const quoteTypeLabel = isProject ? "交付服务报价" : "产品订阅报价";
  const owner = quote.ownerName || quote.ownerUsername || "-";

  return (
    <article
      className={cn(
        "quote-doc quote-doc-v2 quote-sheet-enter relative bg-white text-zinc-900",
        paper && "mx-auto w-full max-w-[840px] px-9 py-8 shadow-[0_1px_2px_rgba(24,24,27,0.06),0_12px_40px_-16px_rgba(24,24,27,0.18)] sm:px-12 sm:py-10",
        className
      )}
    >
      {/* 品牌抬头：左双 logo，右单据名 */}
      <header className="quote-doc-keep flex flex-wrap items-start justify-between gap-6 border-b-2 border-[#d00018] pb-5">
        <div>
          <DualBrandMark />
          <p className="mt-3 text-[10.5px] tracking-[0.14em] text-zinc-500">FDE 技术交付中心 · 企业级交付服务</p>
        </div>
        <div className="text-right">
          <p className="text-[24px] font-semibold leading-none tracking-[0.3em] text-zinc-900">报价单</p>
          <p className="mt-1.5 text-[9.5px] tracking-[0.34em] text-zinc-400">QUOTATION</p>
        </div>
      </header>

      {/* 致客户 + 元信息 */}
      <section className="grid gap-x-10 gap-y-5 border-b border-zinc-200 py-5 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <div>
            <FieldLabel>致 / TO</FieldLabel>
            <p className="mt-1.5 break-words text-[17px] font-semibold leading-6 text-zinc-900">{quote.customerName}</p>
          </div>
          <div>
            <FieldLabel>项目名称 / SUBJECT</FieldLabel>
            <p className="mt-1.5 break-words text-[13px] font-medium leading-6 text-zinc-800">{quote.title}</p>
          </div>
        </div>
        <div className="space-y-1.5 self-end">
          <MetaRow label="报价单号" value={quote.quoteNo} mono />
          <MetaRow label="报价版本" value={`v${revision?.revisionNo ?? 0}`} />
          <MetaRow label="出具日期" value={formatDocDate(quote.createdAt)} />
          {presentation?.validUntil && <MetaRow label="报价有效期至" value={presentation.validUntil} />}
          <MetaRow label="负责人" value={owner} />
          {(presentation?.ownerPhone || company.defaultOwnerPhone) && <MetaRow label="负责人电话" value={presentation?.ownerPhone || company.defaultOwnerPhone} mono />}
          {(presentation?.ownerEmail || company.defaultOwnerEmail) && <MetaRow label="负责人邮箱" value={presentation?.ownerEmail || company.defaultOwnerEmail} />}
          {presentation?.contactName && (
            <MetaRow
              label="联系人"
              value={`${presentation.contactName}${presentation.contactPhone ? ` · ${presentation.contactPhone}` : ""}`}
            />
          )}
          {presentation?.contactEmail && <MetaRow label="邮箱" value={presentation.contactEmail} />}
        </div>
      </section>

      {/* 明细 */}
      <section className="pt-5">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold tracking-[0.02em] text-zinc-900">报价明细</h3>
          <p className="text-[10.5px] text-zinc-500">
            {quoteTypeLabel}
            <span aria-hidden className="mx-2 text-zinc-300">|</span>
            价目表 v{breakdown?.priceBookVersion ?? revision?.priceBookVersion ?? 0}
            <span aria-hidden className="mx-2 text-zinc-300">|</span>
            {breakdown?.config.taxMode === "inclusive" ? "含税价" : "未税价"}
          </p>
        </div>

        {lines.length > 0 ? (
          <table className="quote-doc-table w-full table-fixed border-collapse text-[12.5px]">
            <colgroup>
              <col className="w-10" />
              <col />
              <col className="w-28" />
              <col className="w-24" />
              <col className="w-32" />
            </colgroup>
            <thead>
              <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[10px] font-medium tracking-[0.12em] text-zinc-500">
                <th className="py-2 pl-1 font-medium">No.</th>
                <th className="py-2 font-medium">项目 / 交付内容</th>
                <th className="py-2 text-right font-medium">数量</th>
                <th className="py-2 text-right font-medium">单价</th>
                <th className="py-2 pr-1 text-right font-medium">金额</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, index) => {
                const note = noteFor(line);
                return (
                <tr key={line.key} className="border-b border-zinc-200 align-top">
                  <td className="py-2.5 pl-1 align-top text-[11px] tabular-nums text-zinc-400">
                    {String(index + 1).padStart(2, "0")}
                  </td>
                  <td className="py-2.5 pr-4 align-top">
                    <p className="break-words font-medium leading-5 text-zinc-900">{line.label}</p>
                    {note ? (
                      <p className={cn("mt-0.5 break-words text-[10.5px] leading-4", line.informational ? "text-zinc-400" : "text-zinc-500")}>
                        {note}
                        {line.informational && " · 仅说明，不计入合计"}
                      </p>
                    ) : line.informational ? (
                      <p className="mt-0.5 text-[10.5px] leading-4 text-zinc-400">仅说明，不计入合计</p>
                    ) : null}
                    {presentation?.showLineExplanations && line.explanation && (
                      <p className="mt-1 break-words text-[11px] leading-5 text-zinc-600">计价依据：{line.explanation}</p>
                    )}
                  </td>
                  <td className="py-2.5 text-right align-top text-[11.5px] leading-5 text-zinc-600">{line.workload}</td>
                  <td className="py-2.5 text-right align-top text-[11.5px] tabular-nums leading-5 text-zinc-600">
                    {unitPriceText(line)}
                  </td>
                  <td className={cn(
                    "py-2.5 pr-1 text-right align-top tabular-nums leading-5",
                    line.amountCents < 0 ? "text-emerald-700" : "text-zinc-900",
                    line.informational ? "text-zinc-400" : "font-medium"
                  )}>
                    {formatQuoteMoney(line.amountCents)}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="rounded border border-dashed border-zinc-200 py-10 text-center text-[12px] text-zinc-500">
            该版本还没有可展示的明细。
          </p>
        )}
      </section>

      {/* 合计：左侧灰底账目行（未税小计 + 折扣 + 增值税），右侧白底价税合计卡。增值税只在这里出现。 */}
      {breakdown && totals && (
        <section className="quote-doc-keep mt-5 grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
          <div className="flex flex-col justify-between rounded-sm border border-zinc-300 bg-zinc-50/60 px-4 py-3.5">
            <div className="space-y-2.5">
              {isProject ? (
                <AmountRow label="未税小计" value={formatQuoteMoney(totals.subtotalCents)} />
              ) : (
                <>
                  <AmountRow label="订阅费原价" value={formatQuoteMoney(totals.recurringGrossCents)} />
                  <AmountRow label="一次性费用" value={formatQuoteMoney(totals.oneTimeGrossCents)} />
                  <AmountRow label="未税小计" value={formatQuoteMoney(totals.subtotalCents)} />
                </>
              )}
              <AmountRow
                label="折扣合计"
                value={totals.discountCents > 0 ? formatQuoteMoney(-totals.discountCents) : formatQuoteMoney(0)}
              />
            </div>
            <div className="mt-2.5 border-t border-zinc-300/70 pt-2.5">
              <AmountRow
                label={`${breakdown.config.taxMode === "inclusive" ? "其中税额" : "增值税"}${taxLabel ? `（${taxLabel}）` : ""}`}
                value={formatQuoteMoney(totals.taxCents)}
                strong
              />
            </div>
          </div>

          <div className="quote-doc-total flex flex-col justify-between rounded-sm border border-zinc-300 bg-white px-5 py-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex items-baseline gap-2">
                <span aria-hidden className="inline-block size-1 rounded-[1px] bg-[#d00018]" />
                <FieldLabel className="text-zinc-500">价税合计 / TOTAL</FieldLabel>
              </span>
              <span className="text-[9.5px] tracking-[0.14em] text-zinc-400">
                {taxLabel && breakdown.config.taxMode !== "inclusive" ? `未税小计 + ${taxLabel} 增值税` : "含税价"}
              </span>
            </div>
            <p className="mt-2.5 text-[32px] font-semibold leading-none tracking-[-0.035em] tabular-nums text-zinc-900">
              {formatQuoteMoney(totalCents)}
            </p>
            <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-zinc-200 pt-2">
              <FieldLabel className="text-zinc-500">人民币大写</FieldLabel>
              <span className="text-[11px] font-medium leading-5 text-zinc-700">{formatCentsInChinese(totalCents)}</span>
            </div>
          </div>
        </section>
      )}

      {/* 条款 */}
      {(presentation?.deliveryScope || presentation?.paymentTerms || presentation?.notes) && (
        <section className="quote-doc-keep mt-6 grid gap-x-10 gap-y-4 border-t border-zinc-200 pt-4 sm:grid-cols-2">
          {presentation?.deliveryScope && (
            <div>
              <FieldLabel>交付范围 / SCOPE</FieldLabel>
              <p className="mt-1.5 whitespace-pre-line text-[12px] leading-6 text-zinc-700">{presentation.deliveryScope}</p>
            </div>
          )}
          {presentation?.paymentTerms && (
            <div>
              <FieldLabel>付款条款 / TERMS</FieldLabel>
              <p className="mt-1.5 whitespace-pre-line text-[12px] leading-6 text-zinc-700">{presentation.paymentTerms}</p>
            </div>
          )}
          {presentation?.notes && (
            <div className="sm:col-span-2">
              <FieldLabel>备注 / NOTES</FieldLabel>
              <p className="mt-1.5 whitespace-pre-line text-[12px] leading-6 text-zinc-700">{presentation.notes}</p>
            </div>
          )}
        </section>
      )}

      {/* 双方签署：左右结构对称——同样 3 行（授权代表 / 联系电话·邮箱 / 签署日期），乙方叠加印章水印 */}
      <section className="quote-doc-keep mt-6 grid gap-x-10 gap-y-8 border-t-[1.5px] border-zinc-300 pt-5 sm:grid-cols-2">
        <SignatureBlock
          party="客户方确认（甲方）"
          note="签署即表示接受本报价单所列范围、金额与条款。"
          representative={presentation?.contactName}
          contact={[presentation?.contactPhone, presentation?.contactEmail].filter(Boolean).join(" · ") || null}
        />
        <SignatureBlock
          party="服务提供方（乙方）"
          note={company.fullName}
          representative={owner === "-" ? undefined : owner}
          contact={[presentation?.ownerPhone || company.defaultOwnerPhone, presentation?.ownerEmail || company.defaultOwnerEmail].filter(Boolean).join(" · ") || null}
          seal
        />
      </section>

      {/* 页脚：公司全称 + 官网 + 机器溯源信息，与签署区用 1px 细线分层 */}
      <footer className="quote-doc-keep mt-6 space-y-1.5 border-t border-zinc-200 pt-3 text-[10.5px] leading-4 text-zinc-500">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p className="truncate">{company.fullName}</p>
          {company.website && <p className="shrink-0 font-mono text-[10px] tracking-[0.02em] text-zinc-600">{company.website}</p>}
        </div>
        <div className="flex flex-wrap items-baseline gap-2 text-zinc-400">
          <span className="font-mono font-medium text-zinc-600">{quote.quoteNo}</span>
          <span aria-hidden className="text-zinc-300">·</span>
          <span>本报价单由报价系统按价目表自动计算生成</span>
        </div>
      </footer>
    </article>
  );
}
