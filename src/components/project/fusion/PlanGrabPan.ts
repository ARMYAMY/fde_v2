import { useEffect, type RefObject } from "react";

export function usePlanGrabPan(
  ref: RefObject<HTMLDivElement | null>,
  vertical = false
) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.ownerDocument;
    let gesture:
      { id: number; x: number; y: number; active: boolean } | undefined;
    let suppressUntil = 0;
    const down = (event: PointerEvent) => {
      if (
        event.pointerType !== "mouse" ||
        event.button !== 0 ||
        !event.isPrimary ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const rect = el.getBoundingClientRect();
      if (
        event.clientX >= rect.left + el.clientLeft + el.clientWidth ||
        event.clientY >= rect.top + el.clientTop + el.clientHeight
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          "select,input,textarea,[contenteditable=true],[data-no-pan]"
        )
      )
        return;
      suppressUntil = 0;
      gesture = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        active: false,
      };
    };
    const finish = (event?: PointerEvent) => {
      if (!gesture || (event && event.pointerId !== gesture.id)) return;
      const { id, active } = gesture;
      gesture = undefined;
      if (active) {
        suppressUntil = performance.now() + 500;
        el.classList.remove("p22-is-dragging");
      }
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    };
    const move = (event: PointerEvent) => {
      if (!gesture || event.pointerId !== gesture.id) return;
      if (!(event.buttons & 1)) return finish(event);
      const dx = event.clientX - gesture.x,
        dy = event.clientY - gesture.y;
      if (!gesture.active && Math.hypot(dx, dy) < 5) return;
      if (!gesture.active) {
        gesture.active = true;
        el.classList.add("p22-is-dragging");
        el.setPointerCapture(event.pointerId);
      }
      if (vertical) el.scrollTop -= dy;
      else el.scrollLeft -= dx;
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (performance.now() < suppressUntil) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    el.addEventListener("pointerdown", down);
    root.addEventListener("pointermove", move, { passive: false });
    root.addEventListener("pointerup", finish);
    root.addEventListener("pointercancel", finish);
    el.addEventListener("click", click, true);
    return () => {
      finish();
      el.removeEventListener("pointerdown", down);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", finish);
      root.removeEventListener("pointercancel", finish);
      el.removeEventListener("click", click, true);
    };
  }, [ref, vertical]);
}
