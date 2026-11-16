import type { BuilderRedlineBucket, BuilderSummary } from "./builder";

const SCALE = 10_000n; // 百分比保留 0.0001% 精度，足够覆盖 0.8% / 0.03% / 3% 等参数。
const PERCENT_SCALE = 100n;

/** 把小数百分比转成放大后的整数，避免浮点误差进入底价计算。 */
function scaledPercent(value: number, digits = 4): bigint {
  const text = value.toFixed(digits);
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  const magnitude = BigInt(whole) * SCALE + BigInt((fraction + "0".repeat(digits)).slice(0, digits));
  return negative ? -magnitude : magnitude;
}

/**
 * 守住分流的毛利红线所需的最低未税收入（分）。
 *
 * M = R − C − S·R + B·R，令 M/R = floor，得 R = C / (1 − floor + B − S)。
 * 向上取整到分，避免舍入后低于红线。
 */
function floorRevenueCents(bucket: BuilderRedlineBucket): number | null {
  if (bucket.revenueCents <= 0 || !bucket.knownCost) return null;
  const surchargePct = bucket.revenueCents > 0 ? bucket.surchargeCents / bucket.revenueCents * 100 : 0;
  const rebatePct = bucket.revenueCents > 0 ? bucket.rebateCents / bucket.revenueCents * 100 : 0;
  const denominator = PERCENT_SCALE * SCALE - scaledPercent(bucket.floorPct) + scaledPercent(rebatePct) - scaledPercent(surchargePct);
  if (denominator <= 0n) return null;
  const numerator = BigInt(bucket.costCents) * PERCENT_SCALE * SCALE;
  const cents = (numerator + denominator - 1n) / denominator;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(cents);
}

/** 内部参考：按软/硬两条红线分别计算底价与议价空间；金额均为未税。 */
export function pricingAdvice(summary: BuilderSummary, marginFloorPct?: number) {
  const missingWorkload = summary.lines.some(line => line.item.kind !== "hardware" && line.item.kind !== "supply" && line.effortDays <= 0);
  // 按量计费行必须补齐采购/成本单价，否则不给议价结论。
  const missingHardwareCost = summary.lines.some(line => (line.item.kind === "hardware" || line.item.kind === "supply") && line.costCents <= 0);
  if (!summary.lines.length || summary.missingCostRates || missingWorkload || missingHardwareCost || summary.totals.costCents <= 0) {
    return { ready: false as const, reason: "请先补齐人工成本、采购成本和工作量，再判断议价空间。" };
  }
  // 兼容旧调用：显式传入的单一红线用于覆盖软件/服务红线。
  const software = marginFloorPct != null && Number.isFinite(marginFloorPct)
    ? { ...summary.buckets.software, floorPct: marginFloorPct }
    : summary.buckets.software;
  const softwareFloor = software.revenueCents > 0 ? floorRevenueCents(software) : null;
  const hardwareFloor = summary.buckets.hardware.revenueCents > 0 ? floorRevenueCents(summary.buckets.hardware) : null;
  const floors = [softwareFloor, hardwareFloor].filter((value): value is number => value != null);
  if ((software.revenueCents > 0 && softwareFloor == null) || (summary.buckets.hardware.revenueCents > 0 && hardwareFloor == null)) {
    return { ready: false as const, reason: "有分流缺少可用成本或红线参数（红线须小于 100%），请管理员核对价目表。" };
  }
  const floorCents = floors.reduce((total, value) => total + value, 0);
  if (!Number.isSafeInteger(floorCents)) {
    return { ready: false as const, reason: "底价超出可准确计算的范围，请核对成本和毛利红线。" };
  }
  const roomCents = summary.totals.revenueCents - floorCents;
  return {
    ready: true as const,
    floorCents,
    roomCents,
    softwareFloorCents: softwareFloor,
    hardwareFloorCents: hardwareFloor,
    reason: roomCents < 0
      ? "当前报价低于对应毛利红线（服务/软件 或 硬件），建议调整范围、成本或报价。"
      : "这是按已录入成本和软/硬两条毛利红线计算的空间，折扣仍需按公司规则确认。",
  };
}
