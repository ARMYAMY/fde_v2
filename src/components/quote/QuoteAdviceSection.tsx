import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ListChecks, Loader2, Sparkles, Wrench } from "lucide-react";
import { pricingAdvice } from "@contracts/pricingAdvice";
import { formatCents } from "@/lib/quote";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { stableStringify } from "@contracts/quote";
import { QuoteAiTaskStatus } from "./QuoteAiTaskStatus";
import { cn } from "@/lib/utils";
import type { BuilderSummary, BuilderTaxConfig } from "@contracts/builder";

type Props = {
  summary: BuilderSummary;
  taxConfig: BuilderTaxConfig;
  advice: ReturnType<typeof pricingAdvice>;
  /** 来源报价：仅用于审计上下文。 */
  quoteId?: number;
};

/** 百分比 / 税率转成可代入公式的小数写法：0.35、0.008、0.0003（去掉多余零）。 */
function decimalText(pct: number, digits = 3): string {
  return Number((pct / 100).toFixed(digits)).toString();
}

/** 负数金额写成「−¥…」，不把减号塞在货币符号后面。 */
function signedCents(cents: number): string {
  return cents < 0 ? `−${formatCents(-cents)}` : formatCents(cents);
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
    <abbr title={tip} tabIndex={0} className="cursor-help border-b border-dotted border-zinc-300 text-inherit no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200">
      {name}
    </abbr>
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

type AgentToolTrace = { name: string; argumentsBrief: string };
type NarrativeState = {
  loading: boolean; text: string[]; source: "ai" | "ai-agent" | "rule" | null;
  agentTools: AgentToolTrace[]; agentLatencyMs: number | null;
};

/** 三张小结论卡：标签 + 金额 + 口径小注，每张卡只挂一条结论性说明。 */
function StatTile({ label, value, hint, tone, alert }: { label: string; value: string; hint: string; tone: "red" | "zinc"; alert?: boolean }) {
  return (
    <div className={cn("rounded-xl border px-3.5 py-3 shadow-[0_1px_2px_rgba(24,24,27,0.04)]", alert ? "border-red-200 bg-red-50/60" : "border-zinc-200/80 bg-white")}>
      <dt className={cn("flex items-center gap-1.5 text-[10px] font-medium tracking-wide", alert ? "text-red-700" : "text-zinc-500")}>
        <span aria-hidden className={cn("h-2.5 w-[3px] rounded-full", alert || tone === "red" ? "bg-red-500" : "bg-zinc-300")} />
        {label}
      </dt>
      <dd className={cn("mt-1.5 text-xl font-semibold leading-6 tracking-[-0.01em] tabular-nums", alert ? "text-red-700" : "text-zinc-900")}>
        {value}
        <span className={cn("mt-0.5 block text-[10px] font-normal leading-4 tracking-normal", alert ? "text-red-600/80" : "text-zinc-500")}>{hint}</span>
      </dd>
    </div>
  );
}

/** 公式链单步：序号 + 标题 + 口径 + 一行可代数字的算式 + 取整说明。 */
function FormulaStep({ index, title, meta, formula, note }: { index: string; title: string; meta: ReactNode; formula: ReactNode; note?: ReactNode }) {
  return (
    <li className="flex min-w-0 gap-2.5 rounded-xl bg-zinc-50/70 p-3 ring-1 ring-zinc-200/60">
      <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white text-[10px] font-semibold tabular-nums text-red-600 ring-1 ring-red-200/80">{index}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
          <p className="text-xs font-medium text-zinc-800">{title}</p>
          <p className="text-[10px] leading-4 text-zinc-500">{meta}</p>
        </div>
        <p className="mt-1.5 inline-flex max-w-full flex-wrap items-baseline gap-x-1 gap-y-0.5 rounded-lg bg-white px-2.5 py-1.5 text-[12px] leading-5 tabular-nums text-zinc-700 ring-1 ring-zinc-200/60">{formula}</p>
        {note && <p className="mt-1 text-[10px] leading-4 text-zinc-500">{note}</p>}
      </div>
    </li>
  );
}

type CompositionPart = { name: string; shortName: string; cents: number; fill: string; labelClass: string };

const DONUT_RADIUS = 72;
const DONUT_STROKE = 18;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

/** 图 1：报价构成环形图。纯 SVG（径向柔光 + 细分离缝 + 议价段斜纹），金额与占比在图例里完整给出。 */
function CompositionFigure({ parts, totalCents, revenueCents, roomCents, floorCents }: { parts: CompositionPart[]; totalCents: number; revenueCents: number; roomCents: number; floorCents: number }) {
  const uid = useId().replace(/:/g, "");
  const glowId = `${uid}-glow`;
  const hatchId = `${uid}-hatch`;
  const share = (cents: number) => (totalCents > 0 ? (cents / totalCents) * 100 : 0);
  const floorShare = revenueCents > 0 ? (floorCents / revenueCents) * 100 : 0;
  const gapShare = revenueCents > 0 ? (Math.abs(roomCents) / revenueCents) * 100 : 0;
  const fractions = parts.map(part => (totalCents > 0 ? part.cents / totalCents : 0));
  const arcs = parts.map((part, index) => ({
    ...part,
    fraction: fractions[index],
    start: fractions.slice(0, index).reduce((sum, value) => sum + value, 0),
  }));

  return (
    <figure className="min-w-0 rounded-xl border border-zinc-200/80 bg-white p-4">
      <figcaption className="text-xs font-medium text-zinc-800">报价构成 <span className="font-normal text-zinc-500">· 未税 {formatCents(revenueCents)}</span></figcaption>
      <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:items-center sm:gap-4">
        <svg viewBox="0 0 208 208" role="img" aria-label={parts.map(part => `${part.name} ${formatCents(part.cents)}，占 ${share(part.cents).toFixed(1)}%`).join("；")} className="w-full max-w-[220px] shrink-0 sm:max-w-[240px]">
          <defs>
            <radialGradient id={glowId} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(104 104) scale(100 100)">
              <stop stopColor="#FEF2F2" />
              <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
            </radialGradient>
            <pattern id={hatchId} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="7" height="7" fill="#FEE2E2" />
              <rect width="2.2" height="7" fill="#FCA5A5" opacity="0.75" />
            </pattern>
          </defs>
          <circle cx="104" cy="104" r="100" fill={`url(#${glowId})`} />
          <circle cx="104" cy="104" r={DONUT_RADIUS} fill="none" stroke="#F4F4F5" strokeWidth={DONUT_STROKE} />
          {arcs.map(arc => {
            const gapPx = arc.fraction >= 0.1 ? 3 : arc.fraction >= 0.03 ? 1.5 : 0;
            const dash = Math.max(0, arc.fraction * DONUT_CIRCUMFERENCE - gapPx);
            return (
              <circle
                key={arc.name}
                cx="104" cy="104" r={DONUT_RADIUS}
                fill="none"
                stroke={arc.name === "议价空间" ? `url(#${hatchId})` : arc.fill}
                strokeWidth={DONUT_STROKE}
                strokeDasharray={`${dash} ${DONUT_CIRCUMFERENCE}`}
                transform={`rotate(${arc.start * 360 - 90} 104 104)`}
              />
            );
          })}
          <text x="104" y="96" textAnchor="middle" fontSize="9.5" fill="#71717A">未税报价</text>
          <text x="104" y="122" textAnchor="middle" fontSize="20" fontWeight="600" fill="#18181B">{formatCents(revenueCents)}</text>
          <text x="104" y="140" textAnchor="middle" fontSize="8.5" fill="#A1A1AA">{roomCents >= 0 ? `底价占 ${floorShare.toFixed(1)}%` : `低于底价 ${gapShare.toFixed(1)}%`}</text>
          <path d="M184 18 L185.6 23.4 L191 25 L185.6 26.6 L184 32 L182.4 26.6 L177 25 L182.4 23.4 Z" fill="#FCA5A5" opacity="0.8" />
          <circle cx="194" cy="176" r="2" fill="#E4E4E7" />
        </svg>
        <div className="min-w-0 flex-1">
          <ul className="grid grid-cols-2 gap-x-4 gap-y-2.5">
            {parts.map(part => (
              <li key={part.name} className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] ring-1 ring-inset ring-zinc-900/5 print:ring-zinc-400" style={{ backgroundColor: part.fill }} />
                  <span className="truncate text-[10px] text-zinc-500">{part.name}</span>
                </div>
                <p className="mt-1 flex items-baseline gap-1">
                  <span className="text-[12px] font-semibold tabular-nums text-zinc-900">{formatCents(part.cents)}</span>
                  <span className="text-[10px] tabular-nums text-zinc-400">{share(part.cents).toFixed(1)}%</span>
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-3 border-t border-zinc-100 pt-2 text-[10px] leading-4 text-zinc-500">
            {roomCents >= 0 ? "灰阶是花出去的成本与税费，红色是留下来的毛利，斜纹是可让价空间；红粉交界处就是守住红线的底价位置。" : "灰阶是花出去的成本与税费，红色是当前毛利；本单低于红线底价，缺口另见瀑布图。"}
            红线毛利由价目表设定的红线与退税红利决定。
          </p>
        </div>
      </div>
    </figure>
  );
}

/** 图 2：报价 → 底价瀑布。纯 SVG 柱体 + 虚线水位线 + 斜纹议价段。 */
function WaterfallFigure({ revenueCents, floorCents, roomCents }: { revenueCents: number; floorCents: number; roomCents: number }) {
  const uid = useId().replace(/:/g, "");
  const glowId = `${uid}-glow`;
  const quoteGradientId = `${uid}-quote`;
  const floorGradientId = `${uid}-floor`;
  const hatchId = `${uid}-hatch`;
  const shadowId = `${uid}-shadow`;
  const positive = roomCents >= 0;
  const roomShare = revenueCents > 0 ? (Math.abs(roomCents) / revenueCents) * 100 : 0;
  const plotBottom = 176;
  const plotHeight = 158;
  const scaleMax = Math.max(revenueCents, floorCents, 1);
  const quoteHeight = Math.max(6, (revenueCents / scaleMax) * plotHeight);
  const floorHeight = Math.max(6, (floorCents / scaleMax) * plotHeight);
  const quoteTop = plotBottom - quoteHeight;
  const floorTop = plotBottom - floorHeight;
  const gapTop = Math.min(quoteTop, floorTop);
  const gapHeight = Math.max(4, Math.abs(quoteTop - floorTop));
  const roundedTop = (x: number, y: number, w: number, h: number, r: number) => `M ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} H ${x + w - r} Q ${x + w} ${y} ${x + w} ${y + r} V ${y + h} H ${x} Z`;
  const label = [
    { name: "未税报价", value: formatCents(revenueCents), tone: "zinc" as const },
    { name: positive ? "议价空间" : "缺口", value: `${positive ? "−" : "+"}${formatCents(Math.abs(roomCents))}`, tone: "red" as const },
    { name: "未税底价", value: formatCents(floorCents), tone: "zinc" as const },
  ];

  return (
    <figure className="min-w-0 rounded-xl border border-zinc-200/80 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <figcaption className="text-xs font-medium text-zinc-800">报价 → 底价 <span className="font-normal text-zinc-500">· 空间怎么留的</span></figcaption>
        <span className={cn("text-[10px] font-medium tabular-nums", positive ? "text-red-600" : "text-red-700")}>
          {positive ? `可让价 ${formatCents(roomCents)} · ${roomShare.toFixed(1)}%` : `缺口 ${formatCents(-roomCents)}`}
        </span>
      </div>
      <svg
        viewBox="0 0 360 200"
        role="img"
        aria-label={positive ? `未税报价 ${formatCents(revenueCents)}，减去议价空间 ${formatCents(roomCents)}，得到未税底价 ${formatCents(floorCents)}` : `未税报价 ${formatCents(revenueCents)}，距底价还有缺口 ${formatCents(-roomCents)}，未税底价 ${formatCents(floorCents)}`}
        className="mx-auto mt-3 w-full max-w-[420px] xl:max-w-[380px]"
      >
        <defs>
          <radialGradient id={glowId} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(70 30) scale(130 90)">
            <stop stopColor="#FEF2F2" stopOpacity="0.9" />
            <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={quoteGradientId} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#F87171" />
            <stop offset="1" stopColor="#DC2626" />
          </linearGradient>
          <linearGradient id={floorGradientId} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#52525B" />
            <stop offset="1" stopColor="#27272A" />
          </linearGradient>
          <pattern id={hatchId} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="7" height="7" fill="#FEE2E2" />
            <rect width="2.2" height="7" fill="#FCA5A5" opacity="0.8" />
          </pattern>
          <filter id={shadowId} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="#18181B" floodOpacity="0.1" />
          </filter>
        </defs>
        <rect width="360" height="200" fill={`url(#${glowId})`} />
        <line x1="28" y1={floorTop} x2="268" y2={floorTop} stroke="#D4D4D8" strokeDasharray="4 4" />
        <line x1="92" y1={quoteTop} x2="148" y2={quoteTop} stroke="#D4D4D8" strokeDasharray="3 3" />
        <line x1="212" y1={floorTop} x2="268" y2={floorTop} stroke="#D4D4D8" strokeDasharray="3 3" />
        <g filter={`url(#${shadowId})`}>
          <path d={roundedTop(28, quoteTop, 64, quoteHeight, 7)} fill={`url(#${quoteGradientId})`} />
          <path d={roundedTop(268, floorTop, 64, floorHeight, 7)} fill={`url(#${floorGradientId})`} />
        </g>
        <rect x="148" y={gapTop} width="64" height={gapHeight} rx="6" fill={`url(#${hatchId})`} stroke="#FCA5A5" />
        <line x1="20" y1="176" x2="340" y2="176" stroke="#E4E4E7" strokeWidth="1.5" />
        <line x1="20" y1={floorTop} x2="28" y2={floorTop} stroke="#A1A1AA" />
        <text x="60" y={quoteTop + 18} textAnchor="middle" fontSize="9.5" fontWeight="600" fill="#FFFFFF">{formatCents(revenueCents)}</text>
        <text x="300" y={floorTop + 18} textAnchor="middle" fontSize="9.5" fontWeight="600" fill="#FFFFFF">{formatCents(floorCents)}</text>
        {gapHeight >= 13 && <text x="180" y={gapTop + gapHeight / 2 + 3.5} textAnchor="middle" fontSize="9.5" fontWeight="600" fill="#B91C1C">{positive ? "−" : "+"}{roomShare.toFixed(1)}%</text>}
        <path d="M336 16 L337.4 20.4 L342 21.8 L337.4 23.2 L336 28 L334.6 23.2 L330 21.8 L334.6 20.4 Z" fill="#FCA5A5" opacity="0.8" />
      </svg>
      <div className="mt-2 grid gap-0.5 sm:grid-cols-3 sm:gap-3 sm:text-center">
        {label.map(item => (
          <div key={item.name} className="flex items-baseline justify-between gap-2 sm:block">
            <p className="text-[10px] text-zinc-500">{item.name}</p>
            <p className={cn("whitespace-nowrap text-[10px] font-semibold tabular-nums sm:text-[11px]", item.tone === "red" ? "text-red-700" : "text-zinc-900")}>{item.value}</p>
          </div>
        ))}
      </div>
    </figure>
  );
}

export function QuoteAdviceSection({ summary, taxConfig, advice, quoteId }: Props) {
  const [narr, setNarr] = useState<NarrativeState>({ loading: false, text: [], source: null, agentTools: [], agentLatencyMs: null });
  const cacheRef = useRef<Map<string, { text: string[]; source: "ai" | "ai-agent" | "rule"; agentTools: AgentToolTrace[]; agentLatencyMs: number | null }>>(new Map());
  const floorPct = taxConfig.marginFloorPct;
  const hwFloorPct = taxConfig.hardwareMarginFloorPct;

  // 数字包：仅金额/比率，不含文本，作为缓存键（参数不变不重复调用）
  const numberPack = useMemo(() => JSON.stringify({
    r: summary.totals.revenueCents, c: summary.totals.costCents, s: summary.totals.surchargeCents, b: summary.totals.rebateCents,
    m: summary.marginPct, sw: summary.buckets.software, hw: summary.buckets.hardware,
    f: advice.ready ? advice.floorCents : null, rm: advice.ready ? advice.roomCents : null,
  }), [summary, advice]);
  const requestedPack = useRef<string | null>(null);

  const narrativeInput = {
      revenueCents: summary.totals.revenueCents, costCents: summary.totals.costCents,
      surchargeCents: summary.totals.surchargeCents, rebateCents: summary.totals.rebateCents, marginPct: summary.marginPct,
      software: { revenueCents: summary.buckets.software.revenueCents, costCents: summary.buckets.software.costCents, floorPct: summary.buckets.software.floorPct },
      hardware: summary.buckets.hardware.revenueCents > 0 ? { revenueCents: summary.buckets.hardware.revenueCents, costCents: summary.buckets.hardware.costCents, floorPct: summary.buckets.hardware.floorPct } : null,
      floorCents: advice.floorCents ?? 0, roomCents: advice.roomCents ?? 0,
      ...(quoteId ? { quoteId } : {}),
    };
  const narrative = useQuoteAiTask("advice", {
    enabled: advice.ready, reuseComplete: true,
    accept: input => stableStringify(input) === stableStringify(narrativeInput),
    onSuccess: (result, _input, restored) => { if (restored) setNarr({ loading: false, text: result.sentences, source: result.source, agentTools: result.agentTools ?? [], agentLatencyMs: result.agentLatencyMs ?? null }); },
  });

  useEffect(() => {
    if (!advice.ready) { setNarr({ loading: false, text: [], source: null, agentTools: [], agentLatencyMs: null }); return; }
    const cached = cacheRef.current.get(numberPack);
    if (cached) { setNarr({ loading: false, ...cached }); return; }
    if (requestedPack.current === numberPack) return; // 在途请求，等结果
    requestedPack.current = numberPack;
    setNarr({ loading: true, text: [], source: null, agentTools: [], agentLatencyMs: null });
    let submitted = false;
    const timer = window.setTimeout(() => {
    submitted = true;
    narrative.mutateAsync(narrativeInput).then(result => {
      const value = { text: result.sentences, source: result.source, agentTools: result.agentTools ?? [], agentLatencyMs: result.agentLatencyMs ?? null } as const;
      cacheRef.current.set(numberPack, value);
      if (requestedPack.current === numberPack) setNarr({ loading: false, ...value });
    }).catch(() => {
      const value = { text: ruleNarrative(summary, advice, floorPct, hwFloorPct), source: "rule" as const, agentTools: [], agentLatencyMs: null };
      cacheRef.current.set(numberPack, value);
      if (requestedPack.current === numberPack) setNarr({ loading: false, ...value });
    });
    }, 600);
    return () => {
      window.clearTimeout(timer);
      if (!submitted && requestedPack.current === numberPack) requestedPack.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numberPack, advice.ready]);

  if (!advice.ready) {
    return (
      <section aria-label="报价建议" className="overflow-hidden rounded-xl border border-zinc-200 bg-white text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-5 py-4">
          <h3 className="font-medium text-zinc-900">这单怎么报价更稳妥</h3>
          <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs text-zinc-600">待补齐核算</span>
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
  const floorCents = advice.floorCents;
  // 分母各项均取本单真实比率（与后端 floorRevenueCents 同口径）
  const pct = (cents: number, base: number) => (base > 0 ? (cents / base) * 100 : 0);
  const swSurchargePct = pct(sw.surchargeCents, sw.revenueCents);
  const swRebatePct = pct(sw.rebateCents, sw.revenueCents);
  const hwSurchargePct = pct(hw.surchargeCents, hw.revenueCents);
  const hwRebatePct = pct(hw.rebateCents, hw.revenueCents);
  const roomSharePct = revenueCents > 0 ? (roomCents / revenueCents) * 100 : 0;
  const floorSharePct = revenueCents > 0 ? (floorCents / revenueCents) * 100 : 0;

  // ---- 图表数据（全部来自接口/契约计算，无硬编码）----
  const redlineMarginCents = Math.max(0, floorCents - costCents - summary.totals.surchargeCents + summary.totals.rebateCents);
  // 低于红线时，构成图展示当前毛利（成本 + 税费 + 毛利 = 报价），缺口由瀑布图单独表达。
  const actualMarginCents = Math.max(0, revenueCents - costCents - summary.totals.surchargeCents + summary.totals.rebateCents);
  const compositionMarginCents = roomCents >= 0 ? redlineMarginCents : actualMarginCents;
  const composition: CompositionPart[] = [
    { name: "已录入成本", shortName: "成本", cents: costCents, fill: "#D4D4D8", labelClass: "text-zinc-700" },
    { name: "税费附加", shortName: "税费", cents: summary.totals.surchargeCents, fill: "#E4E4E7", labelClass: "text-zinc-600" },
    { name: roomCents >= 0 ? "红线毛利" : "当前毛利", shortName: "毛利", cents: compositionMarginCents, fill: "#DC2626", labelClass: "text-white" },
    { name: "议价空间", shortName: "可让价", cents: Math.max(0, roomCents), fill: "#FECACA", labelClass: "text-red-800" },
  ].filter(part => part.cents > 0);
  const compositionTotal = Math.max(revenueCents, 1);

  return (
    <section aria-label="报价建议" className="overflow-hidden rounded-xl border border-zinc-200 bg-white text-sm">
      <QuoteAiTaskStatus task={narrative} />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-5 py-4">
        <h3 className="font-medium text-zinc-900">这单怎么报价更稳妥</h3>
        <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium", roomCents < 0 ? "bg-red-50 text-red-700 ring-1 ring-red-100" : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100")}>
          {roomCents < 0 ? <AlertTriangle className="size-3" aria-hidden /> : <CheckCircle2 className="size-3" aria-hidden />}
          {roomCents < 0 ? "需要调整" : "达到团队毛利底线"}
        </span>
      </div>
      <div className="space-y-3 p-5">
        <dl className="grid gap-2.5 sm:grid-cols-3">
          <StatTile
            label="当前未税报价"
            value={formatCents(revenueCents)}
            hint={`另含增值税 ${formatCents(summary.totals.taxCents)}`}
            tone="red"
          />
          <StatTile
            label={`守住红线（软件 ${floorPct}%${hasHardware ? ` / 硬件 ${hwFloorPct}%` : ""}）的未税底价`}
            value={formatCents(floorCents)}
            hint={roomCents >= 0 ? `约为报价的 ${floorSharePct.toFixed(1)}%，再低就要审批` : `比当前报价高 ${Math.abs(roomSharePct).toFixed(1)}%`}
            tone="zinc"
          />
          <StatTile
            label={roomCents >= 0 ? "当前未税议价空间" : "距离底线还差"}
            value={formatCents(Math.abs(roomCents))}
            hint={roomCents >= 0 ? `占未税报价 ${roomSharePct.toFixed(1)}%，谈价上限` : "低于红线，需调整范围、成本或报价"}
            tone="red"
            alert={roomCents < 0}
          />
        </dl>

        {/* 公式摘要行：默认可见，细节在折叠区内 */}
        <div className="rounded-lg bg-zinc-50/70 px-3 py-2 text-[11px] leading-5 text-zinc-600">
          <p>未税底价 = 已录入成本 ÷（1 − 红线 − 退税红利 − 附加税率），软/硬分别计算后相加、向上取整到分；议价空间 = 未税报价 − 未税底价。</p>
          <p className="mt-0.5 text-zinc-500">本单底价 {formatCents(floorCents)}，{roomCents >= 0 ? `报价留了 ${formatCents(roomCents)} 空间。` : `报价还差 ${formatCents(-roomCents)}。`}</p>
        </div>

        <details className="group text-xs text-zinc-500">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-lg py-1 pr-1 font-medium text-zinc-600 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
            公式怎么代数字？看图核对
          </summary>
          <div className="quote-advice-details mt-2 space-y-3 leading-5">
            {/* 公式链：按软/硬分流各一步，最后一步算议价空间；每步挂本单真实数字 */}
            <ol className={cn("grid gap-2.5", hasHardware ? "sm:grid-cols-2 xl:grid-cols-3" : "sm:grid-cols-2")}>
              <FormulaStep
                index="1"
                title="软件底价"
                meta={<span>红线 {sw.floorPct}%{swRebatePct > 0 ? ` · 退税红利 ${swRebatePct.toFixed(2)}%` : ""} · 附加税率 {swSurchargePct.toFixed(2)}%</span>}
                formula={<>
                  <span className="whitespace-nowrap"><VarHint name="成本" tip={VAR_HINTS.cost} /> {formatCents(sw.costCents)}</span>
                  <span className="text-zinc-400">÷</span>
                  <span className="whitespace-nowrap">(1 − {decimalText(sw.floorPct)}{swRebatePct > 0 ? <> + <VarHint name="退税" tip={VAR_HINTS.rebate} /> {decimalText(swRebatePct)}</> : null} − <VarHint name="附加" tip={VAR_HINTS.surcharge} /> {decimalText(swSurchargePct)})</span>
                  <span className="text-zinc-400">=</span>
                  <strong className="font-semibold text-zinc-900">{formatCents(advice.softwareFloorCents ?? 0)}</strong>
                </>}
                note={<span>分母 {((1 - sw.floorPct / 100 + swRebatePct / 100 - swSurchargePct / 100)).toFixed(4)}：1 − 红线 {sw.floorPct}%{swRebatePct > 0 ? ` + 退税 ${swRebatePct.toFixed(2)}%` : ""} − 附加 {swSurchargePct.toFixed(2)}%，向上取整到分。</span>}
              />
              {hasHardware && (
                <FormulaStep
                  index="2"
                  title="硬件底价"
                  meta={<span>红线 {hw.floorPct}%{hwRebatePct > 0 ? ` · 退税红利 ${hwRebatePct.toFixed(2)}%` : ""} · 附加税率 {hwSurchargePct.toFixed(2)}%</span>}
                  formula={<>
                    <span className="whitespace-nowrap">成本 {formatCents(hw.costCents)}</span>
                    <span className="text-zinc-400">÷</span>
                    <span className="whitespace-nowrap">(1 − {decimalText(hw.floorPct)}{hwRebatePct > 0 ? <> + 退税 {decimalText(hwRebatePct)}</> : null} − 附加 {decimalText(hwSurchargePct)})</span>
                    <span className="text-zinc-400">=</span>
                    <strong className="font-semibold text-zinc-900">{formatCents(advice.hardwareFloorCents ?? 0)}</strong>
                  </>}
                  note={<span>分母 {((1 - hw.floorPct / 100 + hwRebatePct / 100 - hwSurchargePct / 100)).toFixed(4)}：1 − 红线 {hw.floorPct}%{hwRebatePct > 0 ? ` + 退税 ${hwRebatePct.toFixed(2)}%` : ""} − 附加 {hwSurchargePct.toFixed(2)}%，向上取整到分。</span>}
                />
              )}
              <FormulaStep
                index={hasHardware ? "3" : "2"}
                title="议价空间"
                meta={<span>未税报价 − 未税底价</span>}
                formula={<>
                  <span className="whitespace-nowrap">{formatCents(revenueCents)}</span>
                  <span className="text-zinc-400">−</span>
                  <span className="whitespace-nowrap">{formatCents(floorCents)}</span>
                  <span className="text-zinc-400">=</span>
                  <strong className={cn("font-semibold", roomCents >= 0 ? "text-zinc-900" : "text-red-700")}>{signedCents(roomCents)}</strong>
                </>}
                note={roomCents >= 0 ? "谈价最多让到这里；再低要审批。向上取整到分，与后端口径一致。" : "距红线还差这个缺口；先调整范围、成本或报价再签约。"}
              />
            </ol>

            {/* 图 1 + 图 2 并排：同一组数字的两种读法，避免长条空卡 */}
            <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
              <CompositionFigure parts={composition} totalCents={compositionTotal} revenueCents={revenueCents} roomCents={roomCents} floorCents={floorCents} />
              <WaterfallFigure revenueCents={revenueCents} floorCents={floorCents} roomCents={roomCents} />
            </div>

            {/* AI 解释 + 核对清单并排；AI 只用接口返回句子，降级标「规则生成」 */}
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
              <div className="rounded-xl border border-zinc-200/80 bg-white p-4">
                <div className="flex items-center gap-2">
                  <span className="flex size-6 items-center justify-center rounded-md bg-red-50 ring-1 ring-red-100"><Sparkles className="size-3.5 text-red-600" aria-hidden /></span>
                  <p className="text-xs font-medium text-zinc-800">AI 怎么看这单</p>
                  {narr.source === "ai-agent" && <span className="ml-auto rounded-full bg-blue-50 px-2 py-0.5 text-[10px] text-blue-600 ring-1 ring-blue-100">中台智能体</span>}
                  {narr.source === "rule" && <span className="ml-auto rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500">规则生成</span>}
                </div>
                {narr.loading ? (
                  <div className="mt-2.5 space-y-2" aria-busy="true">
                    <p className="flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />正在结合本单数字生成…</p>
                    <div aria-hidden className="space-y-1.5">
                      <div className="h-2 w-11/12 animate-pulse rounded-full bg-zinc-100 motion-reduce:animate-none" />
                      <div className="h-2 w-3/4 animate-pulse rounded-full bg-zinc-100 motion-reduce:animate-none" />
                    </div>
                  </div>
                ) : narr.text.length ? (
                  <>
                    <ul className="mt-2.5 space-y-1.5">
                      {narr.text.slice(0, 5).map((sentence, index) => (
                        <li key={index} className={cn("flex gap-2 text-xs leading-5", index === 0 ? "font-medium text-zinc-800" : "text-zinc-600")}><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-red-400" /><span>{sentence}</span></li>
                      ))}
                    </ul>
                    {narr.source === "ai-agent" && narr.agentTools.length > 0 && (
                      <details className="group mt-2.5">
                        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-[10px] text-blue-600/90 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200 [&::-webkit-details-marker]:hidden">
                          <Wrench className="size-3" aria-hidden />
                          调用了 {narr.agentTools.length} 个系统工具{narr.agentLatencyMs ? ` · ${(narr.agentLatencyMs / 1000).toFixed(1)}s` : ""}
                          <ChevronDown className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
                        </summary>
                        <ul className="mt-1.5 space-y-1 rounded-lg bg-blue-50/40 px-2.5 py-1.5 ring-1 ring-blue-100/70">
                          {narr.agentTools.map((tool, index) => (
                            <li key={index} className="text-[10px] leading-4 text-zinc-600">
                              <span className="font-medium text-zinc-800">{tool.name}</span>
                              {tool.argumentsBrief ? <span className="text-zinc-500"> · {tool.argumentsBrief}</span> : null}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </>
                ) : (
                  <p className="mt-2.5 text-xs text-zinc-500">展开本区块后生成。</p>
                )}
              </div>
              <div className="rounded-xl bg-zinc-50/70 p-4 ring-1 ring-zinc-200/60">
                <div className="flex items-center gap-1.5 text-zinc-700">
                  <ListChecks className="size-3.5 text-zinc-400" aria-hidden />
                  <p className="text-xs font-medium">报价前核对</p>
                </div>
                <ul className="mt-2.5 space-y-1.5 text-[11px] leading-5 text-zinc-600">
                  <li className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>差旅、云资源、第三方服务与后续维护是否已计入本单成本。</span></li>
                  <li className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>客户需求范围有变化时，工作量需重新估算，数字随之更新。</span></li>
                  <li className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400" /><span>公司价目表 ≠ 市场成交价；对客户展示的含税总价以报价单为准。</span></li>
                </ul>
              </div>
            </div>
          </div>
        </details>
      </div>
    </section>
  );
}
