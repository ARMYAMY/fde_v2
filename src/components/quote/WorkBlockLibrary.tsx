import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  CATEGORY_LABEL,
  pertExpected,
  workBlockToBuilderItem,
  WORK_BLOCKS,
  type WorkBlock,
  type WorkBlockCategory,
} from "@contracts/workBlocks";
import { AssembleButton, PlusGlyph } from "@/components/quote/AddButtons";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";

type Props = {
  /** 勾选常用服务加入报价单 */
  onAssemble: (items: ReturnType<typeof workBlockToBuilderItem>[]) => void;
  defaultRoleId: string;
};

const FILTERS: Array<{ value: WorkBlockCategory | "all"; label: string }> = [
  { value: "all", label: "全部常用服务" },
  { value: "agent", label: "智能体软件开发" },
  { value: "appliance", label: "软硬一体化" },
  { value: "training", label: "企业课程培训" },
  { value: "outsourcing", label: "纯外包与驻场" },
];

function marketRange(block: WorkBlock) {
  return `${formatCents(block.marketMin * 100)} ~ ${formatCents(block.marketMax * 100)}`;
}

/** 参考投入：三种工期估算取平均，外包按人月、硬件按采购金额单独呈现。 */
function Investment({ block, expected, align = "right" }: { block: WorkBlock; expected: number; align?: "left" | "right" }) {
  const textAlign = align === "right" ? "text-right" : "text-left";
  if (block.kind === "outsourcing") {
    return (
      <div className={textAlign}>
        <p className="text-xs font-semibold tabular-nums text-red-600">1 人 × {expected} 月</p>
        <p className="text-[10px] text-zinc-500">约 {Math.round(expected * 21.75 * 10) / 10} 人天</p>
      </div>
    );
  }
  if (block.kind === "hardware") {
    return (
      <div className={textAlign}>
        <p className="text-xs font-medium text-amber-700">采购金额待填写</p>
        <p className="text-[10px] text-zinc-500">加入后补填实际金额</p>
      </div>
    );
  }
  return <p className={cn(textAlign, "text-xs font-semibold tabular-nums text-red-600")}>{expected} 人天</p>;
}

/**
 * 常用服务清单：勾选即加入报价单。每项按三种工期估算取平均，并对照市场常见价格区间。
 * 宽屏用表格；≤640px 改为卡片列表，避免窄屏把列名与内容逼成逐字换行。
 */
export function WorkBlockLibrary({ onAssemble, defaultRoleId }: Props) {
  const [filter, setFilter] = useState<WorkBlockCategory | "all">("all");
  const [checked, setChecked] = useState<Set<string>>(new Set());

  const blocks = useMemo(
    () => (filter === "all" ? WORK_BLOCKS : WORK_BLOCKS.filter(block => block.category === filter)),
    [filter]
  );

  function toggle(key: string) {
    setChecked(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function assemble() {
    const selected = WORK_BLOCKS.filter(block => checked.has(block.key));
    if (selected.length === 0) return;
    onAssemble(selected.map(block => workBlockToBuilderItem(block, defaultRoleId)));
    setChecked(new Set());
  }

  function assembleOne(block: WorkBlock) {
    onAssemble([workBlockToBuilderItem(block, defaultRoleId)]);
  }

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm print:hidden">
      <div className="relative overflow-hidden border-b border-zinc-200 bg-gradient-to-b from-zinc-50/90 to-white p-4">
        {/* 点阵 + 淡红光晕：只做背景质感，打印隐藏 */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(#d4d4d8_1px,transparent_1px)] [background-size:14px_14px] opacity-30 [mask-image:linear-gradient(to_right,black,transparent_58%)] print:hidden"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute -left-12 -top-16 size-48 rounded-full bg-[radial-gradient(circle,rgba(220,38,38,0.10),rgba(220,38,38,0)_70%)] print:hidden"
        />
        <div className="relative flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-base font-semibold tracking-tight text-zinc-900">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600 py-0.5 pl-2 pr-2.5 text-[10px] font-bold leading-4 tracking-wide text-white shadow-[0_2px_10px_rgba(220,38,38,0.25)]">
                <span aria-hidden className="size-1 rounded-full bg-white/90" />
                可选
              </span>
              <span>常用服务清单</span>
              <span className="text-xs font-normal tabular-nums text-zinc-400">{blocks.length} 条</span>
            </h3>
            <p className="mt-1.5 max-w-[70ch] text-xs leading-5 text-zinc-500">
              参考投入按团队历史项目经验估算；加入后仍可修改，最终价格按当前角色单价计算。
            </p>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <label className="relative block sm:w-auto">
              <span className="sr-only">筛选类型</span>
              <select
                value={filter}
                onChange={event => setFilter(event.target.value as WorkBlockCategory | "all")}
                className="h-9 w-full appearance-none rounded-lg border border-zinc-200 bg-white pl-2.5 pr-8 text-xs font-medium text-zinc-700 transition-colors motion-reduce:transition-none hover:border-zinc-300 focus-visible:outline-none focus-visible:border-red-300 focus-visible:ring-2 focus-visible:ring-red-200 sm:w-auto"
              >
                {FILTERS.map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
            </label>
            <AssembleButton count={checked.size} onClick={assemble} />
          </div>
        </div>
      </div>

      {/* 窄屏：卡片列表（≤640px），勾选与加入都在卡内 */}
      <div className="space-y-2 p-3 sm:hidden">
        {blocks.map(block => {
          const expected = pertExpected(block);
          const isChecked = checked.has(block.key);
          return (
            <div
              key={block.key}
              className={cn(
                "relative overflow-hidden rounded-xl border p-3 transition-colors duration-150 motion-reduce:transition-none",
                "before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-red-600 before:opacity-0 before:transition-opacity before:duration-150 motion-reduce:before:transition-none",
                isChecked ? "border-red-200 bg-red-50/50 before:opacity-100" : "border-zinc-200 bg-white"
              )}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => toggle(block.key)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-zinc-300 accent-red-600"
                  aria-label={`勾选 ${block.name}`}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium leading-5 text-zinc-900 break-words">{block.name}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-zinc-500 break-words">{block.note}</p>
                  <dl className="mt-2 space-y-1 text-[11px] leading-4">
                    <div className="flex gap-2"><dt className="w-16 shrink-0 text-zinc-400">类型</dt><dd className="min-w-0 text-zinc-600">{CATEGORY_LABEL[block.category]}</dd></div>
                    <div className="flex gap-2"><dt className="w-16 shrink-0 text-zinc-400">计费方式</dt><dd className="min-w-0 text-zinc-600">{block.pricingMode}</dd></div>
                    <div className="flex gap-2"><dt className="w-16 shrink-0 text-zinc-400">参考投入</dt><dd className="min-w-0"><Investment block={block} expected={expected} align="left" /></dd></div>
                    <div className="flex gap-2"><dt className="w-16 shrink-0 text-zinc-400">市场参考</dt><dd className="min-w-0 tabular-nums text-zinc-600">{marketRange(block)}</dd></div>
                  </dl>
                  <button
                    type="button"
                    onClick={() => assembleOne(block)}
                    className="group mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors motion-reduce:transition-none hover:border-red-200 hover:bg-red-50/60 hover:text-red-700 active:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-1"
                  >
                    <PlusGlyph className="size-3.5 text-zinc-500 group-hover:text-red-600" />
                    加入报价单
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 宽屏：保留原表格，列宽与不换行约束确保不会被压成竖排单字 */}
      <div className="hidden sm:block sm:overflow-x-auto">
        <table className="w-full min-w-[46rem] text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 text-left text-xs font-medium text-zinc-500">
            <tr>
              <th className="w-14 whitespace-nowrap px-3 py-2.5 text-center">选择</th>
              <th className="whitespace-nowrap px-4 py-2.5">类型</th>
              <th className="min-w-[18rem] px-4 py-2.5">服务名称与交付内容</th>
              <th className="whitespace-nowrap px-4 py-2.5">计费方式</th>
              <th className="whitespace-nowrap px-4 py-2.5 text-right">参考投入</th>
              <th className="whitespace-nowrap px-4 py-2.5 text-right">外部市场参考</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {blocks.map(block => {
              const expected = pertExpected(block);
              const isChecked = checked.has(block.key);
              return (
                <tr
                  key={block.key}
                  className={cn(
                    "group/row relative transition-colors duration-150 motion-reduce:transition-none",
                    "before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:rounded-r-full before:bg-red-600 before:opacity-0 before:transition-opacity before:duration-150 motion-reduce:before:transition-none",
                    isChecked ? "bg-red-50/50 before:opacity-100 hover:bg-red-50/70" : "hover:bg-zinc-50/80"
                  )}
                >
                  <td className="px-3 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggle(block.key)}
                      className="h-4 w-4 cursor-pointer rounded border-zinc-300 accent-red-600 transition-transform duration-150 checked:scale-105 motion-reduce:transition-none"
                      aria-label={`勾选 ${block.name}`}
                    />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-zinc-600">{CATEGORY_LABEL[block.category]}</td>
                  <td className="px-4 py-2.5">
                    <p className={cn("font-medium transition-colors duration-150 motion-reduce:transition-none", isChecked ? "text-red-700" : "text-zinc-900")}>{block.name}</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">{block.note}</p>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-zinc-600">{block.pricingMode}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <Investment block={block} expected={expected} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs tabular-nums text-zinc-600">{marketRange(block)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

    </div>
  );
}
