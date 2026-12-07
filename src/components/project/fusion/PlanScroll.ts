import { usePlanGrabPan } from "./PlanGrabPan";
import { useLayoutEffect, useRef, useState } from "react";

/** Keep a small window of consecutive periods under a native scrollbar. */
export function usePlanScroll(
  initial: number,
  padding: number,
  visibleCount: number,
  vertical: boolean,
  reportFirst: (
    unit: number,
    container: HTMLDivElement,
    cells: HTMLCollection,
    first: number
  ) => void
) {
  const [first, setFirst] = useState(initial - padding);
  const viewport = useRef<HTMLDivElement>(null);
  usePlanGrabPan(viewport, vertical);
  const track = useRef<HTMLDivElement>(null);
  const position = useRef({ unit: initial, offset: 0 });
  const repositioning = useRef(false);
  const report = useRef(reportFirst);
  useLayoutEffect(() => {
    report.current = reportFirst;
  }, [reportFirst]);
  const count = visibleCount + padding * 2;
  const offsetOf = (element: HTMLElement) =>
    vertical ? element.offsetTop : element.offsetLeft;

  useLayoutEffect(() => {
    const container = viewport.current;
    const target = track.current?.children[position.current.unit - first] as
      HTMLElement | undefined;
    if (!container || !target) return;
    const offset =
      (vertical ? target.offsetTop : target.offsetLeft) +
      position.current.offset;
    if (vertical) container.scrollTop = offset;
    else container.scrollLeft = offset;
    repositioning.current = false;
    if (track.current)
      report.current(
        position.current.unit,
        container,
        track.current.children,
        first
      );
  }, [first, vertical]);

  function onScroll() {
    const container = viewport.current,
      cells = track.current?.children;
    if (!container || !cells?.length || repositioning.current) return;
    const offset = vertical ? container.scrollTop : container.scrollLeft;
    let lo = 0,
      hi = cells.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (offsetOf(cells[mid] as HTMLElement) <= offset + 1) lo = mid;
      else hi = mid - 1;
    }
    const unit = first + lo;
    position.current = {
      unit,
      offset: Math.max(0, offset - offsetOf(cells[lo] as HTMLElement)),
    };
    report.current(unit, container, cells, first);
    if (lo < 2 || lo >= count - visibleCount - 2) {
      repositioning.current = true;
      setFirst(unit - padding);
    }
  }
  return { first, count, viewport, track, onScroll };
}
