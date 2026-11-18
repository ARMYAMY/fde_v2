import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import { purchaseOrderLines, purchaseOrderTotals, type PurchaseOrderLineData } from "@contracts/quoteExport";
import { formatDocDate } from "@/lib/quote";
import { cn } from "@/lib/utils";
import { DualBrandMark } from "@/components/quote/QuoteBrand";
import { formatQuoteMoney } from "./quoteMoney";
import { DEFAULT_SHEET_COMPANY, type SheetCompanyProfile } from "./quoteSheetCompany";

type DocumentQuote = {
  quoteNo: string;
  title: string;
  customerName: string;
  ownerName?: string | null;
  ownerUsername?: string | null;
  createdAt?: Date | string | number | null;
};

type DocumentRevision = {
  revisionNo: number;
  priceBookVersion: number;
  breakdownJson: QuoteBreakdown;
};

type Props = {
  quote: DocumentQuote;
  revision: DocumentRevision | null;
  presentation?: QuotePresentation | null;
  company?: SheetCompanyProfile;
  paper?: boolean;
  className?: string;
};

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-[9.5px] font-medium uppercase tracking-[0.16em] text-zinc-400">{children}</p>;
}

function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-[11px]">
      <span className="shrink-0 text-zinc-500">{label}</span>
      <span className={cn("text-right text-zinc-800", mono && "font-mono tabular-nums")}>{value}</span>
    </div>
  );
}

function TotalLine({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-zinc-100 py-1 last:border-b-0">
      <span className="text-[10.5px] text-zinc-500">{label}</span>
      <span className={cn("tabular-nums", strong ? "font-semibold text-[#c8102e]" : "text-zinc-800", strong ? "text-[13px]" : "text-[11.5px]")}>{value}</span>
    </div>
  );
}

function AnnualTable({ rows }: { rows: PurchaseOrderLineData[] }) {
  return (
    <table className="quote-doc-table w-full table-fixed border-collapse text-[10.5px]">
      <colgroup>
        <col className="w-7" />
        <col className="w-[64px]" />
        <col />
        <col className="w-8" />
        <col className="w-[64px]" />
        <col className="w-8" />
        <col className="w-[68px]" />
        <col className="w-[92px]" />
      </colgroup>
      <thead>
        <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[9px] font-medium tracking-[0.08em] text-zinc-500">
          <th className="py-2 pl-1 font-medium">序号</th>
          <th className="py-2 font-medium">产品类型</th>
          <th className="py-2 font-medium">服务的名称和描述</th>
          <th className="py-2 text-center font-medium">数量</th>
          <th className="py-2 text-right font-medium">单价（未税）</th>
          <th className="py-2 text-center font-medium">单位</th>
          <th className="py-2 text-right font-medium">总价（未税）</th>
          <th className="py-2 pr-1 font-medium">备注</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr><td colSpan={8} className="py-4 text-center text-zinc-400">本采购订单不包含年度订阅类产品</td></tr>
        ) : rows.map((row, index) => (
          <tr key={row.key} className="border-b border-zinc-200 align-top">
            <td className="py-2 pl-1 tabular-nums text-zinc-400">{index + 1}</td>
            <td className="py-2 pr-1 text-zinc-600">{row.productType}</td>
            <td className="break-words py-2 pr-2 font-medium leading-4 text-zinc-900">{row.label}</td>
            <td className="py-2 text-center tabular-nums text-zinc-600">{row.quantity}</td>
            <td className="py-2 text-right font-mono tabular-nums text-zinc-800">{formatQuoteMoney(row.unitPriceCents)}</td>
            <td className="py-2 text-center text-zinc-500">{row.unitText}</td>
            <td className="py-2 text-right font-mono font-medium tabular-nums text-zinc-900">{formatQuoteMoney(row.amountCents)}</td>
            <td className="py-2 pr-1 text-[9px] leading-3 text-zinc-500">
              <span className="line-clamp-2" title={row.remark}>{row.remark}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CustomTable({ rows }: { rows: PurchaseOrderLineData[] }) {
  return (
    <table className="quote-doc-table w-full table-fixed border-collapse text-[10.5px]">
      <colgroup>
        <col className="w-7" />
        <col />
        <col className="w-14" />
        <col className="w-[72px]" />
        <col className="w-[72px]" />
        <col className="w-10" />
      </colgroup>
      <thead>
        <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[9px] font-medium tracking-[0.08em] text-zinc-500">
          <th className="py-2 pl-1 font-medium">序号</th>
          <th className="py-2 font-medium">服务的名称和描述</th>
          <th className="py-2 text-center font-medium">数量（人天）</th>
          <th className="py-2 text-right font-medium">单价（未税）</th>
          <th className="py-2 text-right font-medium">总价（未税）</th>
          <th className="py-2 pr-1 text-center font-medium">税率</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr><td colSpan={6} className="py-4 text-center text-zinc-400">本采购订单不包含定制化服务</td></tr>
        ) : rows.map((row, index) => (
          <tr key={row.key} className="border-b border-zinc-200 align-top">
            <td className="py-2 pl-1 tabular-nums text-zinc-400">{index + 1}</td>
            <td className="break-words py-2 pr-2 font-medium leading-4 text-zinc-900">{row.label}</td>
            <td className="py-2 text-center tabular-nums text-zinc-600">{row.quantity}</td>
            <td className="py-2 text-right font-mono tabular-nums text-zinc-800">{formatQuoteMoney(row.unitPriceCents)}</td>
            <td className="py-2 text-right font-mono font-medium tabular-nums text-zinc-900">{formatQuoteMoney(row.amountCents)}</td>
            <td className="py-2 pr-1 text-center text-zinc-500">{row.rateLabel}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * 采购订单（服务销售合同附件一）A4 版式：
 * 与报价单同一份 breakdown，按「年度订阅/运维/增值」与「定制化人天」两段表输出，金额逐行派生。
 * 详情页可切换格式；打印快照复用 article.quote-doc 选择器。
 */
export function QuotePurchaseOrderDocument({
  quote,
  revision,
  presentation,
  company = DEFAULT_SHEET_COMPANY,
  paper = false,
  className,
}: Props) {
  const breakdown = revision?.breakdownJson ?? null;
  const rows = breakdown ? purchaseOrderLines(breakdown) : [];
  const annual = rows.filter(row => row.group === "annual");
  const custom = rows.filter(row => row.group === "custom");
  const annualTotals = purchaseOrderTotals(annual);
  const customTotals = purchaseOrderTotals(custom);
  const buyerEmail = presentation?.contactEmail || "以双方书面确认的邮箱为准";
  const sellerEmail = presentation?.ownerEmail || company.defaultOwnerEmail || "以双方书面确认的邮箱为准";

  return (
    <article
      className={cn(
        "quote-doc quote-doc-v2 relative bg-white text-zinc-900",
        paper && "mx-auto w-full max-w-[840px] px-9 py-8 shadow-[0_1px_2px_rgba(24,24,27,0.06),0_12px_40px_-16px_rgba(24,24,27,0.18)] sm:px-12 sm:py-10",
        className,
      )}
    >
      <header className="quote-doc-keep flex flex-wrap items-start justify-between gap-6 border-b-2 border-[#d00018] pb-5">
        <div>
          <DualBrandMark />
          <p className="mt-3 text-[10.5px] tracking-[0.14em] text-zinc-500">FDE 技术交付中心 · 企业级交付服务</p>
        </div>
        <div className="text-right">
          <p className="text-[24px] font-semibold leading-none tracking-[0.16em] text-zinc-900">采购订单</p>
          <p className="mt-1.5 text-[9.5px] tracking-[0.26em] text-zinc-400">PURCHASE ORDER · 附件一</p>
        </div>
      </header>

      <section className="grid gap-x-10 gap-y-5 border-b border-zinc-200 py-5 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <div>
            <FieldLabel>甲方 / BUYER</FieldLabel>
            <p className="mt-1.5 break-words text-[17px] font-semibold leading-6 text-zinc-900">{quote.customerName}</p>
          </div>
          <div>
            <FieldLabel>项目名称 / SUBJECT</FieldLabel>
            <p className="mt-1.5 break-words text-[13px] font-medium leading-6 text-zinc-800">{quote.title}</p>
          </div>
          <p className="text-[11px] leading-5 text-zinc-500">本采购订单作为主协议附件，是主协议不可分割的一部分；本订单与主协议约定不一致的，以本订单约定为准。</p>
        </div>
        <div className="space-y-1.5 self-end">
          <MetaRow label="报价单号" value={quote.quoteNo} mono />
          <MetaRow label="报价版本" value={`v${revision?.revisionNo ?? 0}`} />
          <MetaRow label="出具日期" value={formatDocDate(quote.createdAt)} />
          <MetaRow label="乙方" value={company.fullName} />
          {(presentation?.contactName || presentation?.contactEmail) && (
            <MetaRow label="甲方联系人" value={[presentation?.contactName, presentation?.contactEmail].filter(Boolean).join(" · ")} />
          )}
        </div>
      </section>

      <section className="pt-5">
        <h3 className="text-[13px] font-semibold tracking-[0.02em] text-zinc-900">一、产品明细（年度订阅 / 运维 / 增值服务）</h3>
        <div className="mt-2.5">
          <AnnualTable rows={annual} />
        </div>
        <div className="mt-2.5 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2">
          <TotalLine label="税率" value={annualTotals.taxRateText} />
          <TotalLine label="每年总价（未税）" value={formatQuoteMoney(annualTotals.excludingTaxCents)} />
          <TotalLine label="每年总价（含税）" value={formatQuoteMoney(annualTotals.includingTaxCents)} />
          <TotalLine label="年合计（未税）" value={formatQuoteMoney(annualTotals.excludingTaxCents)} />
          <TotalLine label="年合计（含税）" value={formatQuoteMoney(annualTotals.includingTaxCents)} strong />
        </div>
      </section>

      <section className="pt-5">
        <h3 className="text-[13px] font-semibold tracking-[0.02em] text-zinc-900">二、定制化服务（按人天）</h3>
        <div className="mt-2.5">
          <CustomTable rows={custom} />
        </div>
        <div className="mt-2.5 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2">
          <TotalLine label="总价（未税）" value={formatQuoteMoney(customTotals.excludingTaxCents)} />
          <TotalLine label="税率" value={customTotals.taxRateText} />
          <TotalLine label="总价（含税）" value={formatQuoteMoney(customTotals.includingTaxCents)} strong />
        </div>
      </section>

      <section className="pt-5">
        <h3 className="text-[13px] font-semibold tracking-[0.02em] text-zinc-900">三、交付地点及信息</h3>
        <p className="mt-2 text-[11.5px] leading-6 text-zinc-600">
          软件及无实物交付方式为指定邮箱交付。双方通过本合同及采购订单中约定的指定联系人邮箱交付产品：甲方 {buyerEmail}；乙方 {sellerEmail}。
        </p>
        <h3 className="mt-4 text-[13px] font-semibold tracking-[0.02em] text-zinc-900">四、其他</h3>
        <p className="mt-2 text-[11.5px] leading-6 text-zinc-600">
          本采购订单一式二份，双方各执一份，具有同等法律效力。本订单与主协议约定不一致的，以本订单约定为准。
        </p>
      </section>

      <section className="quote-doc-keep mt-6 grid gap-6 border-t border-zinc-200 pt-5 sm:grid-cols-2">
        {[
          { party: "甲方（盖章）", name: quote.customerName, contact: buyerEmail },
          { party: "乙方（盖章）", name: company.fullName, contact: sellerEmail },
        ].map(item => (
          <div key={item.party}>
            <p className="border-b border-zinc-200 pb-2 text-[12.5px] font-semibold text-zinc-900">{item.party}</p>
            <p className="mt-2 text-[11.5px] leading-5 text-zinc-700">单位名称：{item.name}</p>
            <p className="mt-1 text-[11px] text-zinc-500">联系邮箱：{item.contact}</p>
            <p className="mt-4 flex items-baseline gap-2 text-[11px] text-zinc-600">授权代表：<span className="flex-1 border-b border-zinc-300 pb-0.5 text-zinc-300">&nbsp;</span></p>
            <p className="mt-2.5 text-[11px] text-zinc-600">日期：<span className="inline-block w-6 border-b border-zinc-300" />年<span className="inline-block w-4 border-b border-zinc-300" />月<span className="inline-block w-4 border-b border-zinc-300" />日</p>
          </div>
        ))}
      </section>

      <footer className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3 text-[9.5px] text-zinc-400">
        <span>{company.fullName}</span>
        <span className="font-mono tabular-nums">本订单依据报价 {quote.quoteNo} 生成</span>
      </footer>
    </article>
  );
}
