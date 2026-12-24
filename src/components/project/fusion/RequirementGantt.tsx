import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { compareGanttRequirements } from "../../../../domain/project/requirementOrder";
import {
  taskRange,
  dayLabel,
  fromDay,
  requirementStatus,
  stages,
  statusText,
  type Model,
  type Requirement,
} from "./PlanModel";
import { usePlanGrabPan } from "./PlanGrabPan";
import { usePlanToday } from "./PlanToday";

type GanttRow = {
  title: string;
  req?: Requirement;
  start?: number;
  end?: number;
  status?: string;
};

export function RequirementGantt({
  model,
  onSelect,
}: {
  model: Model;
  onSelect: (id: number) => void;
}) {
  const today = usePlanToday();
  const newest = model.reqs.at(-1);
  const initialStage =
    model.groups.find(g => g.rows.some(row => row.id === newest?.id))?.stage ??
    stages[0];
  const [choice, setChoice] = useState({
    latest: newest?.id,
    stage: initialStage,
  });
  const stage = choice.latest === newest?.id ? choice.stage : initialStage;
  const setStage = (next: string) =>
    setChoice({ latest: newest?.id, stage: next });
  const scroller = useRef<HTMLDivElement>(null);
  usePlanGrabPan(scroller);
  const [viewport, setViewport] = useState({ width: 900, left: 0 });
  const { groups, byRequirement } = model;
  const rows = useMemo(() => {
    return groups.flatMap<GanttRow>(group => {
      if (stage !== "全部" && group.stage !== stage) return [];
      const entries = group.rows.map(req => {
        const tasks = byRequirement.get(req.id) ?? [];
        const status = requirementStatus(tasks);
        // A fully cancelled requirement keeps its last planned period for the dashed bar.
        let start: number | undefined;
        let end: number | undefined;
        for (const task of tasks) {
          if (task.status === "cancelled" && status !== "cancelled") continue;
          const range = taskRange(task);
          if (!range || range.end < range.start) continue;
          start = Math.min(start ?? range.start, range.start);
          end = Math.max(end ?? range.end, range.end);
        }
        return { title: req.title, req, start, end, status };
      });
      entries.sort(compareGanttRequirements);
      return stage === "全部" ? [{ title: group.stage }, ...entries] : entries;
    });
  }, [groups, byRequirement, stage]);
  const anchor = rows.find(row => row.start !== undefined)?.start ?? today;
  const key = stage + ":" + anchor;
  const [pan, setPan] = useState({ key: "", start: 0 });
  const base = anchor - 110;
  const first = pan.key === key ? pan.start : base;
  const last = first + 219;
  const dateWidth = Math.max(1, viewport.width / 17);
  const width = (last - first + 1) * dateWidth;
  const firstAtLastPaint = useRef(first);
  const previousStage = useRef("");
  const previousWidth = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const resize = () =>
      setViewport(v =>
        v.width === el.clientWidth
          ? v
          : { width: el.clientWidth, left: el.scrollLeft }
      );
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (previousStage.current !== key) {
      previousStage.current = key;
      el.scrollLeft = (anchor - first) * dateWidth;
    } else if (firstAtLastPaint.current !== first) {
      el.scrollLeft += (firstAtLastPaint.current - first) * dateWidth;
    } else if (previousWidth.current && previousWidth.current !== dateWidth) {
      el.scrollLeft = (el.scrollLeft / previousWidth.current) * dateWidth;
    }
    previousWidth.current = dateWidth;
    firstAtLastPaint.current = first;
    setViewport(v =>
      v.left === el.scrollLeft ? v : { ...v, left: el.scrollLeft }
    );
  }, [key, anchor, first, dateWidth]);
  const leftDay = Math.max(
    first,
    first + Math.floor(viewport.left / dateWidth) - 1
  );
  const days = Array.from(
    {
      length: Math.max(
        0,
        Math.min(last - leftDay + 1, Math.ceil(viewport.width / dateWidth) + 3)
      ),
    },
    (_, i) => leftDay + i
  );
  return (
    <section className="fp-panel p1-panel p17-requirement-gantt">
      <div className="p1-panel-heading">
        <h2>项目甘特图</h2>
        <label className="fp-gantt-stage p30-gantt-phase-filter">
          <span>阶段：</span>
          <select
            className="p30-gantt-phase-select"
            aria-label="甘特图阶段"
            value={stage}
            onChange={e => setStage(e.target.value)}
          >
            {["全部", ...stages].map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="fp-gantt p17-gantt-shell">
        <div className="fp-gantt-labels p17-gantt-labels">
          <div className="p17-gantt-label-head">需求</div>
          {!rows.length && <div className="p17-gantt-empty">暂无需求</div>}
          {rows.map(r =>
            r.req ? (
              <button
                type="button"
                key={r.req.id}
                className="p17-gantt-name"
                title={r.title}
                onClick={() => onSelect(r.req!.id)}
              >
                {r.title}
              </button>
            ) : (
              <strong
                className="p17-gantt-name p30-gantt-stage-name"
                key={r.title}
              >
                {r.title}
              </strong>
            )
          )}
        </div>
        <div
          className="fp-gantt-scroll p17-gantt-scroll"
          ref={scroller}
          onScroll={e => {
            const left = e.currentTarget.scrollLeft;
            setViewport(v => ({ ...v, left }));
            if (left < dateWidth * 17) setPan({ key, start: first - 110 });
            else if (
              left + e.currentTarget.clientWidth >
              width - dateWidth * 17
            )
              setPan({ key, start: first + 110 });
          }}
          role="region"
          tabIndex={0}
          onKeyDown={event => {
            const steps: Record<string, number> = {
              ArrowLeft: -1,
              ArrowRight: 1,
              PageUp: -17,
              PageDown: 17,
            };
            if (Object.hasOwn(steps, event.key)) {
              event.preventDefault();
              event.currentTarget.scrollLeft += steps[event.key] * dateWidth;
            }
          }}
          aria-label="需求甘特图日期，左右滚动查看"
        >
          <div
            className="fp-gantt-days p17-gantt-canvas"
            style={{ width, height: 40 + Math.max(1, rows.length) * 48 }}
          >
            {days.map(day => (
              <div
                key={day}
                className={
                  "fp-gantt-day p17-gantt-day" +
                  ([0, 6].includes(fromDay(day).getUTCDay())
                    ? " weekend"
                    : "") +
                  (day === today ? " today" : "")
                }
                style={{
                  left: (day - first) * dateWidth,
                  width: dateWidth,
                  height: "100%",
                }}
              >
                <span className="p17-gantt-day-label">
                  {dateWidth >= 34 ? dayLabel(day) : fromDay(day).getUTCDate()}
                </span>
              </div>
            ))}
            {today >= first && today <= last && (
              <div
                className="p17-gantt-today"
                style={{
                  left: (today - first + 0.5) * dateWidth,
                  height: rows.length * 48,
                }}
              />
            )}
            {rows.map((r, index) => {
              const top = 40 + index * 48;
              if (!r.req)
                return (
                  <div
                    key={r.title}
                    className="p17-gantt-row p30-gantt-stage-row"
                    style={{ top, height: 48 }}
                  />
                );
              const req = r.req;
              if (r.start === undefined || r.end === undefined)
                return (
                  <div
                    key={req.id}
                    className="p17-gantt-row"
                    style={{ top, height: 48 }}
                  >
                    <span
                      className="p17-gantt-unscheduled"
                      style={{ left: viewport.left + 12 }}
                    >
                      待安排
                    </span>
                  </div>
                );
              const left = (r.start - first) * dateWidth,
                barWidth = (r.end - r.start + 1) * dateWidth;
              const label =
                r.title +
                "，" +
                dayLabel(r.start, "long") +
                " 至 " +
                dayLabel(r.end, "long") +
                "，" +
                statusText(r.status!);
              return (
                <div
                  key={req.id}
                  className="p17-gantt-row"
                  style={{ top, height: 48 }}
                >
                  <button
                    className={"fp-gantt-bar p17-gantt-bar " + r.status}
                    data-status={statusText(r.status!)}
                    title={label}
                    aria-label={label}
                    style={{ left, width: barWidth }}
                    onClick={() => onSelect(req.id)}
                  >
                    <span
                      className="p17-gantt-bar-status"
                      style={{
                        left: Math.min(
                          barWidth,
                          Math.max(6, viewport.left - left + 6)
                        ),
                        right: 4,
                      }}
                    >
                      {statusText(r.status!)}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {!rows.length && <p className="fp-empty">暂无需求</p>}
    </section>
  );
}
