import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { pricingAdvice } from "@contracts/pricingAdvice";
import { formatCents } from "@/lib/quote";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import type { BuilderSummary, BuilderTaxConfig } from "@contracts/builder";

type Props = {
  summary: BuilderSummary;
  taxConfig: BuilderTaxConfig;
  advice: ReturnType<typeof pricingAdvice>;
};

/** 百分比 / 税率转成可代入公式的小数写法：0.35、0.008、0.0003（去掉多余零）。 */
function decimalText(pct: number, digits = 3): string {
  return Number((pct / 100).toFixed(digits)).toString();
}

/** 变量定义（首次出现给一句话解释，行内小字 + 悬停 title，不新开弹窗）。 */
const VAR_HINTS = {
  cost: "已录入成本：明细中各角色人天成本与硬件采购金额之和（内部口径）",
  floor: "毛利红线：软件/服务与硬件代采分别考核的最低毛利率（%），由价目表设定",
  rebate: "退税红利：自研软件即征即退，开票税率与实际税负之差计入毛利",
  surcharge: "附加税率：城建税、教育费附加与印花税的综合内部费率",
} as const;

function VarHint({ name, tip }: { name: string; tip: string }) {
  return (
    <abbr title={tip} tabIndex={0} className="cursor-help border-b border-dotted border-zinc-300 text-zinc-500 no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200">
      {name}
    </abbr>
  );
}

/** 分数排版：分子 ÷ 分母，纯 CSS 分式，不糊图片。 */
function Fraction({ numerator, denominator }: { numerator: React.ReactNode; denominator: React.ReactNode }) {
  return (
    <span className="mx-1 inline-flex flex-col items-center align-middle leading-tight">
      <span className="px-2">{numerator}</span>
      <span aria-hidden className="my-0.5 h-px w-full bg-zinc-300" />
      <span className="px-2">{denominator}</span>
    </span>
  );
}

/** 由真实数字拼出的确定性句子：AI 不可用/超时/未配置时的降级模板（标「规则生成」）。 */
function ruleNarrative(summary: BuilderSummary, advice: NonNullable<Props["advice"] & { ready: true }>, floorPct: number, hwFloorPct: number): string[] {
  const sentences: string[] = [];
  const marginPct = summary.marginPct;
  const room = advice.roomCents;
  if (room >= 0) {
    sentences.push(`当前报价毛利率 ${marginPct.toFixed(1)}%，高于软件 ${floorPct}%${summary.buckets.hardware.revenueCents > 0 ? ` / 硬件 ${hwFloorPct}%` : ""}的红线，能报。`);
    sentences.push(`价格里的缓冲是 ${formatCents(room)}（占未税报价 ${((room / summary.totals.revenueCents) * 100).toFixed(1)}%），谈价时最多让到这里，再低就要审批。`);
  } else {
    sentences.push(`当前报价距红线底价还差 ${formatCents(-room)}，直接按这个价签会跌破毛利红线，需要调整范围、成本或报价。`);
  }
  if (summary.missingCostRates) sentences.push("部分角色缺内部成本，毛利和空间都只是估计，请先补全。");
  sentences.push("下一步：确认差旅、云资源和第三方费用是否已计入，再向客户报价。");
  return sentences;
}

type NarrativeState = { loading: boolean; text: string[]; source: "ai" | "rule" | null };

export function QuoteAdviceSection({ summary, taxConfig, advice }: Props) {
  const narrative = trpc.quote.adviceNarrative.useMutation();
  const [narr, setNarr] = useState<NarrativeState>({ loading: false, text: [], source: null });
  const cacheRef = useRef<Map<string, { text: string[]; source: "ai" | "rule" }>>(new Map());
  const floorPct = taxConfig.marginFloorPct;
  const hwFloorPct = taxConfig.hardwareMarginFloorPct;

  // 数字包：仅金额/比率，不含文本，作为缓存键（参数不变不重复调用）
  const numberPack = useMemo(() => JSON.stringify({
    r: summary.totals.revenueCents, c: summary.totals.costCents, s: summary.totals.surchargeCents, b: summary.totals.rebateCents,
    m: summary.marginPct, sw: summary.buckets.software, hw: summary.buckets.hardware,
    f: advice.ready ? advice.floorCents : null, rm: advice.ready ? advice.roomCents : null,
  }), [summary, advice]);
  const requestedPack = useRef<string | null>(null);

  useEffect(() => {
    if (!advice.ready) { setNarr({ loading: false, text: [], source: null }); return; }
    const cached = cacheRef.current.get(numberPack);
    if (cached) { setNarr({ loading: false, ...cached }); return; }
    if (requestedPack.current === numberPack) return; // 在途请求，等结果
    requestedPack.current = numberPack;
    setNarr({ loading: true, text: [], source: null });
    narrative.mutateAsync({
      revenueCents: summary.totals.revenueCents, costCents: summary.totals.costCents,
      surchargeCents: summary.totals.surchargeCents, rebateCents: summary.totals.rebateCents, marginPct: summary.marginPct,
      software: { revenueCents: summary.buckets.software.revenueCents, costCents: summary.buckets.software.costCents, floorPct: summary.buckets.software.floorPct },
      hardware: summary.buckets.hardware.revenueCents > 0 ? { revenueCents: summary.buckets.hardware.revenueCents, costCents: summary.buckets.hardware.costCents, floorPct: summary.buckets.hardware.floorPct } : null,
      floorCents: advice.floorCents, roomCents: advice.roomCents,
    }).then(result => {
      const value = { text: result.sentences, source: result.source } as const;
      cacheRef.current.set(numberPack, value);
      if (requestedPack.current === numberPack) setNarr({ loading: false, ...value });
    }).catch(() => {
      const value = { text: ruleNarrative(summary, advice, floorPct, hwFloorPct), source: "rule" as const };
      cacheRef.current.set(numberPack, value);
      if (requestedPack.current === numberPack) setNarr({ loading: false, ...value });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numberPack, advice.ready]);

  if (!advice.ready) {
    return (
      <section aria-label="报价建议" className="overflow-hidden rounded-xl border border-zinc-200 bg-white text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-5 py-4">
          <h3 className="font-medium text-zinc-900">这单怎么报价更稳妥</h3>
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs text-amber-800">待补齐核算</span>
        </div>
        <p className="px-5 py-4 text-xs leading-5 text-zinc-600">{advice.reason}</p>
      </section>
    );
  }

  const sw = summary.buckets.software;
  const hw = summary.buckets.hardware;
  const hasHardware = hw.revenueCents > 0;
  const roomCents = advice.roomCents;
  const revenueCents = summary.totals.revenueCents;
  const costCents = summary.totals.costCents;
  // 分母各项均取本单真实比率（与后端 floorRevenueCents 同口径）
  const pct = (cents: number, base: number) => (base > 0 ? (cents / base) * 100 : 0);
  const swSurchargePct = pct(sw.surchargeCents, sw.revenueCents);
  const swRebatePct = pct(sw.rebateCents, sw.revenueCents);
  const hwSurchargePct = pct(hw.surchargeCents, hw.revenueCents);
  const hwRebatePct = pct(hw.rebateCents, hw.revenueCents);

  // ---- 图表数据（全部来自接口/契约计算，无硬编码）----
  const floorCents = advice.floorCents;
  const redlineMarginCents = Math.max(0, floorCents - costCents - summary.totals.surchargeCents + summary.totals.rebateCents);
  const composition = [
    { name: "已录入成本", cents: costCents, fill: "#a1a1aa" },
    { name: "税费附加", cents: summary.totals.surchargeCents, fill: "#d4d4d8" },
    { name: "红线毛利", cents: redlineMarginCents, fill: "#ef4444" },
    { name: "议价空间", cents: Math.max(0, revenueCents - floorCents), fill: "#fca5a5" },
  ].filter(part => part.cents > 0);
  const compositionTotal = composition.reduce((total, part) => total + part.cents, 0) || 1;

  const waterfall = hasHardware
    ? [
        { name: "未税报价", cents: revenueCents, kind: "total" as const },
        { name: "软件议价空间", cents: -Math.max(0, sw.revenueCents - (advice.softwareFloorCents ?? 0)), kind: "down" as const },
        { name: "软件红线底价", cents: advice.softwareFloorCents ?? 0, kind: "sub" as const },
        { name: "硬件议价空间", cents: -Math.max(0, hw.revenueCents - (advice.hardwareFloorCents ?? 0)), kind: "down" as const },
        { name: "未税底价", cents: floorCents, kind: "total" as const },
      ]
    : [
        { name: "未税报价", cents: revenueCents, kind: "total" as const },
        { name: "议价空间", cents: -Math.max(0, roomCents), kind: "down" as const },
        { name: "未税底价", cents: floorCents, kind: "total" as const },
      ];

  return (
    <section aria-label="报价建议" className="overflow-hidden rounded-xl border border-zinc-200 bg-white text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-5 py-4">
        <h3 className="font-medium text-zinc-900">这单怎么报价更稳妥</h3>
        <span className={cn("rounded-full px-2.5 py-1 text-xs", roomCents < 0 ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-800")}>
          {roomCents < 0 ? "需要调整" : "达到团队毛利底线"}
        </span>
      </div>
      <div className="space-y-4 p-5">
        <dl className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg bg-zinc-50 p-3"><dt className="text-xs text-zinc-500">当前未税报价</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{formatCents(revenueCents)}</dd></div>
          <div className="rounded-lg bg-zinc-50 p-3"><dt className="text-xs text-zinc-500">守住红线（软件 {floorPct}%{hasHardware ? ` / 硬件 ${hwFloorPct}%` : ""}）的未税底价</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{formatCents(floorCents)}</dd></div>
          <div className={cn("rounded-lg p-3", roomCents < 0 ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900")}><dt className="text-xs">{roomCents >= 0 ? "当前未税议价空间" : "距离底线还差"}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{formatCents(Math.abs(roomCents))}</dd></div>
        </dl>

        {/* 公式摘要行：默认可见的 ~2 行 */}
        <p className="text-xs leading-5 text-zinc-600">
          未税底价 = 已录入成本 ÷（1 − 红线 − 退税红利 − 附加税率）· 软/硬分别算后相加、向上取整到分；议价空间 = 未税报价 − 未税底价。
          <span className="text-zinc-500"> {roomCents >= 0 ? `本单底价 ${formatCents(floorCents)}，报价留了 ${formatCents(roomCents)} 空间。` : `本单底价 ${formatCents(floorCents)}，报价还差 ${formatCents(-roomCents)}。`}</span>
        </p>

        <details className="text-xs text-zinc-500">
          <summary className="cursor-pointer py-1 font-medium text-zinc-600">公式怎么代数字？看图核对</summary>
          <div className="quote-advice-details mt-2 space-y-4 leading-5">
            {/* 公式链：3 步，每步挂本单真实数字 */}
            <ol className="space-y-3 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4">
              <li className="min-w-0">
                <p className="text-zinc-700"><strong>① 软件底价</strong>（红线 {sw.floorPct}%{swRebatePct > 0 ? `，退税红利 ${swRebatePct.toFixed(2)}%` : ""}，附加税率 {swSurchargePct.toFixed(2)}%）：</p>
                <p className="mt-1 overflow-x-auto whitespace-nowrap rounded-lg bg-white px-3 py-2 font-mono text-[11px] tabular-nums text-zinc-800">
                  <VarHint name="成本" tip={VAR_HINTS.cost} /> {formatCents(sw.costCents)} ÷ <Fraction numerator={<>{`1 − ${decimalText(sw.floorPct)}`}{swRebatePct > 0 ? <> + <VarHint name="退税" tip={VAR_HINTS.rebate} /> {decimalText(swRebatePct)}</> : null} − <VarHint name="附加" tip={VAR_HINTS.surcharge} /> {decimalText(swSurchargePct)}</>} denominator={<span>{`= ${(1 - sw.floorPct / 100 + swRebatePct / 100 - swSurchargePct / 100).toFixed(4)}`}</span>} /> = {formatCents(advice.softwareFloorCents ?? 0)}
                </p>
              </li>
              {hasHardware && (
                <li className="min-w-0">
                  <p className="text-zinc-700"><strong>② 硬件底价</strong>（红线 {hw.floorPct}%，附加税率 {hwSurchargePct.toFixed(2)}%）：</p>
                  <p className="mt-1 overflow-x-auto whitespace-nowrap rounded-lg bg-white px-3 py-2 font-mono text-[11px] tabular-nums text-zinc-800">
                    成本 {formatCents(hw.costCents)} ÷ <Fraction numerator={<>{`1 − ${decimalText(hw.floorPct)}`}{hwRebatePct > 0 ? <> + 退税 {decimalText(hwRebatePct)}</> : null} − 附加 {decimalText(hwSurchargePct)}</>} denominator={<span>{`= ${(1 - hw.floorPct / 100 + hwRebatePct / 100 - hwSurchargePct / 100).toFixed(4)}`}</span>} /> = {formatCents(advice.hardwareFloorCents ?? 0)}
                  </p>
                </li>
              )}
              <li>
                <p className="text-zinc-700"><strong>{hasHardware ? "③" : "②"} 议价空间</strong>：未税报价 {formatCents(revenueCents)} − 未税底价 {formatCents(floorCents)} = <strong className="tabular-nums">{formatCents(roomCents)}</strong>（{roomCents >= 0 ? "让价最多让到这里" : "需补足的缺口"}，向上取整到分，与后端口径一致）。</p>
              </li>
            </ol>

            {/* 图 1：报价构成（水平百分比堆叠条，黑白可读：带名称+金额+占比标签） */}
            <figure className="rounded-xl border border-zinc-200/80 p-4">
              <figcaption className="text-zinc-700">报价构成：{formatCents(revenueCents)} 里装了什么</figcaption>
              <div className="mt-3 flex h-7 w-full overflow-hidden rounded-lg print:border print:border-zinc-300" role="img" aria-label={composition.map(part => `${part.name} ${formatCents(part.cents)}，占 ${((part.cents / compositionTotal) * 100).toFixed(1)}%`).join("；")}>
                {composition.map(part => (
                  <div key={part.name} className="h-full shrink-0 print:border-r print:border-zinc-300" style={{ width: `${(part.cents / compositionTotal) * 100}%`, backgroundColor: part.fill }} title={`${part.name} ${formatCents(part.cents)}`} />
                ))}
              </div>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                {composition.map(part => (
                  <li key={part.name} className="flex items-center gap-1.5 text-[11px] text-zinc-600">
                    <span aria-hidden className="size-2.5 rounded-sm print:border print:border-zinc-400" style={{ backgroundColor: part.fill }} />
                    {part.name} <span className="tabular-nums font-medium text-zinc-800">{formatCents(part.cents)}</span> · {((part.cents / compositionTotal) * 100).toFixed(1)}%
                  </li>
                ))}
              </ul>
            </figure>

            {/* 图 2：报价 → 底价瀑布（纯 CSS 柱，金额标签不靠颜色） */}
            <figure className="rounded-xl border border-zinc-200/80 p-4">
              <figcaption className="text-zinc-700">报价 {formatCents(revenueCents)} → 底价 {formatCents(floorCents)}：空间怎么留的</figcaption>
              <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: `repeat(${waterfall.length}, minmax(0, 1fr))` }}>
                {waterfall.map((step, index) => {
                  const maxCents = Math.max(...waterfall.map(s => Math.abs(s.cents)));
                  const barCents = Math.abs(step.cents);
                  return (
                    <div key={`${step.name}-${index}`} className="flex min-w-0 flex-col items-center gap-1 text-center">
                      <span className="tabular-nums text-[10px] text-zinc-700">{step.kind === "down" ? "−" : ""}{formatCents(barCents)}</span>
                      <div className="flex h-24 w-full items-end justify-center rounded-md bg-zinc-100 print:border print:border-zinc-300">
                        <div className={cn("w-5/6 rounded-md print:border print:border-zinc-500", step.kind === "down" ? "bg-amber-200 print:bg-white" : "bg-red-500 print:bg-zinc-200")} style={{ height: `${Math.max(4, (barCents / maxCents) * 100)}%` }} />
                      </div>
                      <span className="text-[10px] leading-3 text-zinc-500">{step.name}</span>
                    </div>
                  );
                })}
              </div>
            </figure>

            {/* AI 解释：3-5 句人话，结论先行；降级标「规则生成」 */}
            <div className="rounded-xl border border-zinc-200/80 bg-gradient-to-br from-white to-zinc-50/60 p-4">
              <div className="flex items-center gap-1.5 text-zinc-700">
                <Sparkles className="size-3.5 text-red-500" aria-hidden />
                <p className="font-medium">AI 怎么看这单</p>
                {narr.source === "rule" && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500">规则生成</span>}
              </div>
              {narr.loading ? (
                <p className="mt-2 flex items-center gap-1.5 text-zinc-500"><Loader2 className="size-3.5 animate-spin" />正在结合本单数字生成…</p>
              ) : narr.text.length ? (
                <ul className="mt-2 space-y-1.5">
                  {narr.text.slice(0, 5).map((sentence, index) => (
                    <li key={index} className="flex gap-2 leading-5 text-zinc-600"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-red-400" /><span>{sentence}</span></li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-zinc-500">展开本区块后生成。</p>
              )}
            </div>

            {/* 核对清单：≤3 条一句话 + 含税总价声明 */}
            <ul className="space-y-1.5 rounded-xl border border-zinc-200/80 p-4">
              <li className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>差旅、云资源、第三方服务与后续维护是否已计入本单成本。</span></li>
              <li className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>客户需求范围有变化时，工作量需重新估算，数字随之更新。</span></li>
              <li className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>公司价目表 ≠ 市场成交价；对客户展示的含税总价以报价单为准。</span></li>
            </ul>
          </div>
        </details>
      </div>
    </section>
  );
}
