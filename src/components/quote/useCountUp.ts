/**
 * 报价模块数字滚动公共 hook。
 *
 * 与 BuilderKpiBar 内已有 useCountUp 同规格抽出（rAF、400ms、ease-out cubic、
 * 结束后精确落值、reduced-motion 直接落值），供 KPI 与页面金额滚动复用，
 * 消除多处重复实现。保持原实现语义：目标值不变时不动画；
 * 数字用 tabular-nums 展示，不产生布局抖动。
 */
import { useEffect, useRef, useState } from "react";

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function useCountUp(target: number, format: (value: number) => string): string {
  const [display, setDisplay] = useState(() => format(target));
  const fromRef = useRef(target);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    if (from === target || !Number.isFinite(target) || !Number.isFinite(from)) {
      fromRef.current = target;
      setDisplay(format(target));
      return;
    }
    if (prefersReducedMotion()) {
      fromRef.current = target;
      setDisplay(format(target));
      return;
    }
    const startedAt = performance.now();
    const duration = 400;
    const tick = (now: number) => {
      // 测试环境与个别浏览器会给 rAF 回调传 0 或回退时间戳，钳制到 [0,1] 避免外推出天价中间值。
      const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
      const eased = 1 - Math.pow(1 - progress, 3);
      const value = from + (target - from) * eased;
      if (progress >= 1) {
        fromRef.current = target;
        setDisplay(format(target));
        return;
      }
      setDisplay(format(value));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      fromRef.current = target;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return display;
}
