import type { PointerEvent as ReactPointerEvent } from "react";
import { moveTask } from "../../../../domain/project/taskOrder";
import "./taskDrag.css";

// Only card padding and empty grid cell space are handles. Never intercept a
// descendant of an editor, a button, a selectable value or a portalled popup.
export function beginTaskDrag(event: ReactPointerEvent<HTMLDivElement>, ids: number[], drop: (ids: number[]) => void) {
  if (event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary) return;
  const list = event.currentTarget;
  const target = event.target;
  if (!(target instanceof HTMLElement) || !list.contains(target)) return;
  const source = target.closest<HTMLElement>("article[data-task-id]");
  if (!source || source.parentElement !== list) return;
  if (target !== source && !(target.parentElement === source && target.matches("div.fp-task-cell"))) return;
  if (list.querySelector("textarea, input, select, .p15-popover, [aria-expanded=true]")) return;
  const cards = [...list.querySelectorAll<HTMLElement>(":scope > article[data-task-id]")];
  const id = Number(source.dataset.taskId);
  const { pointerId, clientX, clientY } = event;
  let started = false;
  let marker: HTMLElement | undefined;
  let frame = 0;

  function gapAt(x: number, y: number) {
    const bounds = list.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom + 6) return -1;
    const over = document.elementFromPoint(x, y);
    if (!over || !list.parentElement?.contains(over)) return -1;
    const index = cards.findIndex(card => {
      const box = card.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    return index < 0 ? cards.length : index;
  }
  function position(x: number, y: number) {
    const gap = gapAt(x, y);
    marker?.removeAttribute("data-insert");
    if (gap < 0) return;
    marker = cards[gap] ?? cards[cards.length - 1];
    marker.dataset.insert = gap === cards.length ? "after" : "before";
    // Only scroll from visible list space. The sticky workspace bar is never a drop target.
    const header = document.elementFromPoint(x, 0)?.closest("header.sticky");
    const top = header?.getBoundingClientRect().bottom ?? 0;
    const delta = y < top + 48 && gap > 0 ? -12 :
      y > window.innerHeight - 48 && gap < cards.length ? 12 : 0;
    if (delta) {
      frame = requestAnimationFrame(() => {
        window.scrollBy(0, delta);
        position(x, y);
      });
    }
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== pointerId) return;
    if (!(e.buttons & 1)) return cancel();
    if (!started) {
      if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6) return;
      started = true;
      list.dataset.dragging = "";
      source!.dataset.dragSource = "";
      list.setPointerCapture(pointerId);
    }
    e.preventDefault();
    cancelAnimationFrame(frame);
    position(e.clientX, e.clientY);
  }
  function finish(e: PointerEvent) {
    if (e.pointerId !== pointerId) return;
    const gap = started ? gapAt(e.clientX, e.clientY) : -1;
    cancel();
    const next = moveTask(ids, id, gap);
    if (next !== ids) drop(next);
  }
  function escape(e: KeyboardEvent) {
    if (e.key === "Escape") cancel();
  }
  function cancel() {
    cancelAnimationFrame(frame);
    marker?.removeAttribute("data-insert");
    source?.removeAttribute("data-drag-source");
    list.removeAttribute("data-dragging");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("keydown", escape);
    list.removeEventListener("lostpointercapture", cancel);
    if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId);
  }
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("blur", cancel);
  window.addEventListener("keydown", escape);
  list.addEventListener("lostpointercapture", cancel);
  return cancel;
}
