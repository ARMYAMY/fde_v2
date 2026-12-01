import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";

type Props = ComponentPropsWithoutRef<"div"> & {
  items: string;
  motionKey?: string | number;
};
export function PlanEntrance({ items, motionKey, ...props }: Props) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = root.current;
    if (!area || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    const entered = new Set<Element>();
    const animations: Animation[] = [];
    let frame = 0,
      quiet = 0;
    const visible = (el: Element) => {
      const bounds = el.getBoundingClientRect();
      if (
        !bounds.width ||
        !bounds.height ||
        bounds.bottom <= 0 ||
        bounds.top >= innerHeight
      )
        return false;
      for (
        let parent = el.parentElement;
        parent && parent !== area;
        parent = parent.parentElement
      ) {
        if (
          !/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)
        )
          continue;
        const clip = parent.getBoundingClientRect();
        if (bounds.bottom <= clip.top || bounds.top >= clip.bottom)
          return false;
      }
      return true;
    };
    const run = () => {
      const cards = Array.from(area.querySelectorAll(items)).filter(
        el => !entered.has(el) && visible(el)
      );
      if (!cards.length) return;
      const leaves = cards.filter(
        el => !cards.some(child => child !== el && el.contains(child))
      );
      const step = Math.min(32, 320 / Math.max(1, leaves.length - 1));
      cards.forEach(el => {
        entered.add(el);
        const i = leaves.indexOf(el);
        const keyframes =
          i < 0
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, translate: "0 24px", offset: 0 },
                { opacity: 1, translate: "0 -3px", offset: 0.78 },
                { opacity: 1, translate: "0 0", offset: 1 },
              ];
        const animation = el.animate(keyframes, {
          duration: i < 0 ? 220 : 440,
          delay: Math.max(i, 0) * step,
          easing: "cubic-bezier(.2,.75,.25,1)",
          fill: "backwards",
        });
        animation.id = "p25-entry";
        animations.push(animation);
      });
      // A tab can mount its panel before its data arrives.
      clearTimeout(quiet);
      quiet = window.setTimeout(() => observer.disconnect(), 550);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(run);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(area, { childList: true, subtree: true });
    schedule();
    const deadline = window.setTimeout(() => observer.disconnect(), 8000);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(quiet);
      clearTimeout(deadline);
      animations.forEach(a => a.cancel());
    };
  }, [items, motionKey]);
  return <div {...props} ref={root} />;
}
