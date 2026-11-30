import {
  createContext,
  useContext,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { ReadonlyStageRequirements } from "./RequirementCard";
import { PlanEntrance } from "./PlanEntrance";
import { TaskCards } from "./TaskCards";
import { usePlanScroll } from "./PlanScroll";
import { usePlanToday } from "./PlanToday";
import {
  dayLabel,
  dayValue,
  fromDay,
  monthDay,
  requirementStatus,
  taskOverlap,
  taskRange,
  usePlanModel,
  weekStart,
  type Model,
  type PlanProps,
  type Task,
} from "./PlanModel";
import "./PlanViews.css";

type Scale = "周" | "月" | "年";
type Period = { start: number; end: number; title: string; sub: string };
type Drill =
  | { kind: "tasks"; label: string; itemIds: number[]; compact?: boolean }
  | { kind: "stage"; stage: string };
const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
// Epoch day 4 is a Monday, so week indices stay integral across year boundaries.
const weekIndex = (day: number) => (weekStart(day) - 4) / 7;
const weekDay = (unit: number) => 4 + unit * 7;
function periodAt(unit: number, scale: Scale): Period {
  if (scale === "周")
    return {
      start: unit,
      end: unit,
      title: dayLabel(unit),
      sub: weekdays[unit - weekStart(unit)],
    };
  if (scale === "月") {
    const start = weekDay(unit);
    return {
      start,
      end: start + 6,
      title: dayLabel(start) + "—" + dayLabel(start + 6),
      sub: String(fromDay(start).getUTCFullYear()),
    };
  }
  const year = Math.floor(unit / 12),
    month = unit - year * 12;
  const start = Date.UTC(year, month, 1) / 86400000;
  return {
    start,
    end: monthDay(start, 1) - 1,
    title: month + 1 + "月",
    sub: String(year),
  };
}

const palette = ["blue", "rose", "teal", "violet", "amber"];
const MemberColors = createContext<Record<number, string> | undefined>(
  undefined
);
function OwnerLine({ task }: { task: Task }) {
  const name = task.ownerName || "未指定";
  const colors = useContext(MemberColors);
  const color =
    colors?.[task.ownerUserId ?? 0] ??
    palette[(task.ownerUserId ?? 0) % palette.length];
  return (
    <span className="p19-calendar-owner">
      <span aria-hidden="true" className={"p3-avatar " + color}>
        {name.slice(0, 1)}
      </span>
      <span className="p19-calendar-owner-name">{name}</span>
    </span>
  );
}
function EventCard({
  task,
  blank = false,
  onClick,
}: {
  task: Task;
  blank?: boolean;
  onClick: () => void;
}) {
  const title = (task.ownerName || "未指定") + (blank ? "" : "：" + task.title);
  return (
    <button
      className={
        "fp-event p19-calendar-task p28-timeline-task" +
        (blank ? " p28-timeline-task--blank" : "")
      }
      type="button"
      aria-label={title}
      title={title}
      onClick={onClick}
    >
      <OwnerLine task={task} />
      <p className="p19-calendar-task-title">{blank ? " " : task.title}</p>
    </button>
  );
}
function StagePins({
  day,
  model,
  open,
  style,
  calendar = false,
}: {
  day: number;
  model: Model;
  open: (name: string) => void;
  style?: CSSProperties;
  calendar?: boolean;
}) {
  const matches = model.groups.filter(group => group.start === day);
  if (!matches.length) return null;
  return (
    <div
      className={
        "p38-stage-starts" + (calendar ? " p38-calendar-stage-starts" : "")
      }
      style={style}
    >
      {matches.map(group => (
        <button
          className="fp-pin p38-stage-start"
          type="button"
          key={group.stage}
          aria-label={group.stage + "阶段开始，查看该阶段全部需求"}
          onClick={() => open(group.stage)}
        >
          <svg
            viewBox="0 0 24 24"
            className="p38-stage-pin"
            fill="currentColor"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M8 3h8l-1 6 4 4v2H5v-2l4-4-1-6Z" />
            <path d="M12 15v7" fill="none" />
          </svg>
          <span className="p38-stage-name">{group.stage}</span>
        </button>
      ))}
    </div>
  );
}
function Timeline({
  anchor,
  centerCurrent,
  scale,
  model,
  today,
  open,
  onFirstDay,
}: {
  anchor: number;
  centerCurrent: boolean;
  scale: Scale;
  model: Model;
  today: number;
  open: (d: Drill) => void;
  onFirstDay: (day: number) => void;
}) {
  const count = scale === "周" ? 7 : scale === "月" ? 4.25 : 12;
  const date = fromDay(anchor);
  const initial =
    scale === "周"
      ? weekStart(anchor)
      : scale === "月"
        ? weekIndex(centerCurrent ? anchor - 14 : monthDay(anchor))
        : date.getUTCFullYear() * 12 +
          (centerCurrent ? date.getUTCMonth() - 5 : 0);
  const {
    first,
    count: columnCount,
    viewport,
    track,
    onScroll,
  } = usePlanScroll(
    initial,
    scale === "周" ? 21 : 12,
    Math.ceil(count),
    false,
    unit => onFirstDay(periodAt(unit, scale).start)
  );
  const byStart = useMemo(() => {
    const groups = new Map<number, Task[]>();
    const listed = model.tasks
      .flatMap(task => {
        const day =
          dayValue(task.plannedStartDate) ?? dayValue(task.plannedEndDate);
        return day === null ? [] : [{ day, task }];
      })
      .sort(
        (a, b) => a.day - b.day || a.task.title.localeCompare(b.task.title)
      );
    for (const { day, task } of listed) {
      const unit =
        scale === "周" ? day : scale === "月" ? weekStart(day) : monthDay(day);
      const group = groups.get(unit) ?? [];
      group.push(task);
      groups.set(unit, group);
    }
    return groups;
  }, [model.tasks, scale]);
  const periods = Array.from({ length: columnCount }, (_, i) =>
    periodAt(first + i, scale)
  );
  return (
    <div
      ref={viewport}
      onScroll={onScroll}
      className="fp-axis-scroll fp-timeline-scroll p3-horizontal-timeline p28-timeline-scroll"
      data-timeline-scale={scale}
      tabIndex={0}
      role="region"
      aria-label="项目时间线，横向浏览不同日期"
    >
      <div
        ref={track}
        className={
          "fp-timeline p3-timeline-track p28-timeline-track fp-scale-" + scale
        }
        style={{
          gridTemplateColumns:
            "repeat(" +
            periods.length +
            ", " +
            (scale === "年"
              ? "max(110px, calc(100cqw / 12))"
              : "calc(100cqw / " + count + ")") +
            ")",
        }}
      >
        {periods.map(p => {
          const tasks = byStart.get(p.start) ?? [];
          const details = () =>
            open({
              kind: "tasks",
              label:
                (scale === "年"
                  ? p.sub + "年" + p.title
                  : scale === "月"
                    ? dayLabel(p.start, "long") + "—" + dayLabel(p.end)
                    : dayLabel(p.start, "long")) + " · 全部事件",
              itemIds: tasks.map(t => t.id),
              compact: scale !== "周",
            });
          const people = new Set<number | null>();
          const shown =
            scale === "周"
              ? tasks.slice(0, 2)
              : tasks.filter(t => {
                  if (people.has(t.ownerUserId)) return false;
                  people.add(t.ownerUserId);
                  return true;
                });
          const stageHeight = Math.max(
            55,
            ...model.groups.map(g =>
              g.start === null
                ? 0
                : model.groups.filter(x => x.start === g.start).length * 22 + 14
            )
          );
          return (
            <section
              key={p.start}
              data-first-day={p.start}
              className={
                "fp-period p3-time-column" +
                (today >= p.start && today <= p.end ? " is-today" : "")
              }
            >
              <div
                className="p3-time-tick"
                style={scale === "周" ? { minHeight: stageHeight } : undefined}
              >
                <strong>{p.title}</strong>
                <span>{p.sub}</span>
                {scale === "周" && (
                  <StagePins
                    day={p.start}
                    model={model}
                    open={stage => open({ kind: "stage", stage })}
                  />
                )}
              </div>
              <div className="p3-time-line">
                <i />
              </div>
              <div className="p3-time-events">
                {shown.map(t => (
                  <EventCard
                    key={t.id}
                    task={t}
                    blank={scale !== "周"}
                    onClick={details}
                  />
                ))}
                {scale === "周" && tasks.length > 2 && (
                  <button
                    type="button"
                    className="p21-calendar-more"
                    onClick={details}
                  >
                    共{tasks.length}项 · 查看详情
                  </button>
                )}
                {!tasks.length && <span className="p3-time-empty">—</span>}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
function MonthCalendar({
  anchor,
  model,
  today,
  open,
  onFirstDay,
}: {
  anchor: number;
  model: Model;
  today: number;
  open: (d: Drill) => void;
  onFirstDay: (day: number) => void;
}) {
  const [month, setMonth] = useState(monthDay(anchor));
  const { first, count, viewport, track, onScroll } = usePlanScroll(
    weekIndex(anchor),
    10,
    6,
    true,
    (unit, container, cells, initialUnit) => {
      const start = weekDay(unit);
      const index = unit - initialUnit;
      let height = 0;
      for (let row = index; row < index + 6; row++) {
        height += (cells[row] as HTMLElement | undefined)?.offsetHeight || 119;
      }
      container.style.setProperty("--calendar-visible-height", height + "px");
      container.parentElement?.style.setProperty(
        "--fp-calendar-gutter",
        container.offsetWidth - container.clientWidth + "px"
      );
      const areas = new Map<number, number>();
      const top = container.scrollTop;
      const bottom = top + height;
      let middle = monthDay(start + 20);
      for (let row = index; row < cells.length; row++) {
        const cell = cells[row] as HTMLElement;
        if (cell.offsetTop >= bottom) break;
        const overlap = Math.max(
          0,
          Math.min(bottom, cell.offsetTop + cell.offsetHeight) -
            Math.max(top, cell.offsetTop)
        );
        const monday = weekDay(initialUnit + row);
        if (
          cell.offsetTop <= top + height / 2 &&
          cell.offsetTop + cell.offsetHeight > top + height / 2
        )
          middle = monthDay(monday + 3);
        for (let column = 0; column < 7; column++) {
          const current = monthDay(monday + column);
          areas.set(current, (areas.get(current) ?? 0) + overlap);
        }
      }
      const chosen = [...areas].reduce(
        (best, candidate) =>
          candidate[1] > best[1] ||
          (candidate[1] === best[1] && candidate[0] === middle)
            ? candidate
            : best,
        [middle, 0]
      )[0];
      setMonth(chosen);
      onFirstDay(chosen - 6);
    }
  );
  return (
    <div className="fp-axis-scroll p18-calendar-shell">
      <div className="fp-calendar" aria-label="项目日历">
        <div className="p18-calendar-weekdays">
          {weekdays.map(day => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div
          className="fp-calendar-weeks p20-calendar-scroll"
          ref={viewport}
          onScroll={onScroll}
          tabIndex={0}
          role="region"
          aria-label="项目日历，连续六周，上下滚动查看日期"
        >
          <div ref={track} className="fp-weeks-track">
            {Array.from({ length: count }, (_, i) => (
              <CalendarWeek
                key={first + i}
                first={weekDay(first + i)}
                monthStart={month}
                monthEnd={monthDay(month, 1) - 1}
                model={model}
                today={today}
                open={open}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
function CalendarWeek({
  first,
  monthStart,
  monthEnd,
  model,
  today,
  open,
}: {
  first: number;
  monthStart: number;
  monthEnd: number;
  model: Model;
  today: number;
  open: (d: Drill) => void;
}) {
  const days = Array.from({ length: 7 }, (_, i) => first + i);
  const weekTasks = model.tasks.filter(t => taskOverlap(t, first, first + 6));
  const daily = days.map(day =>
    weekTasks.filter(task => taskOverlap(task, day, day))
  );
  const openDay = (col: number) =>
    open({
      kind: "tasks",
      label: dayLabel(days[col], "long") + " · 全部事件",
      itemIds: daily[col].map(t => t.id),
    });
  const candidates = weekTasks
    .map(t => ({ t, range: taskRange(t)! }))
    .sort(
      (a, b) =>
        Math.max(first, a.range.start) - Math.max(first, b.range.start) ||
        a.range.start - b.range.start ||
        b.range.end - a.range.end ||
        a.t.id - b.t.id
    );
  const lanes: number[] = [];
  const segments = candidates.map(({ t, range }) => {
    const col = Math.max(0, range.start - first),
      end = Math.min(6, range.end - first),
      span = end - col + 1,
      mask = ((1 << span) - 1) << col;
    let lane = lanes.findIndex(used => (used & mask) === 0);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = (lanes[lane] || 0) | mask;
    return { task: t, from: col, to: end, lane };
  });
  const slots = Math.max(1, Math.min(2, lanes.length));
  const pins = Math.max(
    1,
    ...days.map(day => model.groups.filter(g => g.start === day).length)
  );
  const header = 26 + (pins - 1) * 22,
    height = (slots === 1 ? 119 : 177) + header - 26;
  return (
    <div
      className="p19-calendar-week fp-cal-days"
      style={{
        height,
        gridTemplateRows: header + "px repeat(" + slots + ",52px) 22px",
      }}
    >
      {days.map((day, col) => (
        <div
          key={day}
          className={
            "p19-calendar-day" +
            (day < monthStart || day > monthEnd ? " is-adjacent" : "") +
            (day === today ? " is-today" : "") +
            (col > 4 ? " is-weekend" : "")
          }
          style={{ gridColumn: col + 1, gridRow: "1/-1" }}
        >
          <span className="p18-calendar-date">{fromDay(day).getUTCDate()}</span>
        </div>
      ))}
      {days.map((day, col) => (
        <StagePins
          key={day}
          day={day}
          model={model}
          calendar
          style={{ gridColumn: col + 1, gridRow: 1 }}
          open={stage => open({ kind: "stage", stage })}
        />
      ))}
      {segments
        .filter(s => s.lane < 2)
        .map(({ task, from, to, lane }) => (
          <button
            key={task.id}
            type="button"
            className="fp-event p19-calendar-task"
            style={{
              gridColumn: from + 1 + " / span " + (to - from + 1),
              gridRow: lane + 2,
            }}
            aria-label={(task.ownerName || "未指定") + "：" + task.title}
            onClick={e => {
              const box = e.currentTarget.getBoundingClientRect();
              const index =
                e.detail === 0
                  ? from
                  : Math.min(
                      to,
                      Math.max(
                        from,
                        from +
                          Math.floor(
                            ((e.clientX - box.left) * (to - from + 1)) /
                              box.width
                          )
                      )
                    );
              openDay(index);
            }}
          >
            <OwnerLine task={task} />
            <p className="p19-calendar-task-title">{task.title}</p>
          </button>
        ))}
      {daily.map(
        (rows, col) =>
          rows.length > 0 && (
            <button
              type="button"
              key={col}
              className="p21-calendar-more"
              style={{ gridColumn: col + 1, gridRow: slots + 2 }}
              onClick={() => openDay(col)}
            >
              共{rows.length}项 · 查看详情
            </button>
          )
      )}
    </div>
  );
}
export function FusionPlan(props: PlanProps) {
  const model = usePlanModel(props),
    today = usePlanToday();
  const [navigation, setNavigation] = useState({
    day: today,
    revision: 0,
    centerCurrent: false,
  });
  const [firstDay, setFirstDay] = useState(weekStart(today));
  const [calendar, setCalendar] = useState(false);
  const [scale, setScale] = useState<Scale>("周");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [manualDrill, setDrill] = useState<Drill | null>(null);
  const [params, setParams] = useSearchParams();
  const targetTask = Number(params.get("task"));
  const targeted = model.tasks.find(t => t.id === targetTask);
  const drill: Drill | null =
    manualDrill ??
    (targeted
      ? { kind: "tasks", label: targeted.title, itemIds: [targetTask] }
      : null);
  function closeDrill() {
    setDrill(null);
    if (params.has("task")) {
      const next = new URLSearchParams(params);
      next.delete("task");
      setParams(next, { replace: true });
    }
  }
  const confirm = useConfirm(),
    navigate = useNavigate();
  function goTo(day: number, centerCurrent = false) {
    setNavigation(current => ({
      day,
      revision: current.revision + 1,
      centerCurrent,
    }));
  }
  const focusDay = calendar
    ? firstDay + 6
    : scale === "月"
      ? firstDay + 14
      : scale === "年"
        ? monthDay(firstDay, 5)
        : firstDay;
  const focusDate = fromDay(focusDay);
  const periodTitle = calendar
    ? focusDate.getUTCFullYear() + "年" + (focusDate.getUTCMonth() + 1) + "月"
    : scale === "年"
      ? focusDate.getUTCFullYear() + "年"
      : dayLabel(firstDay, "long") +
        "—" +
        dayLabel(firstDay + (scale === "周" ? 6 : 29)).replace("/", "月") +
        "日";
  function move(direction: number) {
    const mode = calendar ? "月" : scale;
    goTo(
      mode === "周"
        ? firstDay + direction * 7
        : mode === "月"
          ? monthDay(focusDay, direction)
          : Date.UTC(focusDate.getUTCFullYear() + direction, 0, 1) / 86400000
    );
  }
  async function jump(id: number, title: string) {
    if (
      await confirm({
        title: "是否跳转到该需求对应的任务列表页？",
        description: <span className="fp-jump-name">{title}</span>,
        confirmLabel: "确定",
      })
    )
      navigate(
        "/projects/" + props.projectId + "?tab=requirements&requirement=" + id
      );
  }
  if (model.error)
    return (
      <div role="alert" className="fp-empty">
        {model.error.message}
      </div>
    );
  if (model.loading)
    return (
      <div role="status" className="fp-empty">
        正在读取项目计划…
      </div>
    );
  return (
    <MemberColors.Provider value={model.local.memberColors}>
      <PlanEntrance
        className="fp-view"
        items=".p1-panel,.p30-stage-card"
        motionKey={calendar ? 1 : 0}
      >
        <section
          className={
            "fp-panel p1-panel " +
            (calendar
              ? "p18-calendar-panel p28-calendar-panel"
              : "p28-timeline-panel p3-timeline-panel p4-continuous-timeline" +
                (scale === "周" ? " p31-week-timeline" : ""))
          }
        >
          <header className="fp-heading p28-plan-heading">
            <h2>{calendar ? "项目日历" : "项目时间线"}</h2>
            <button
              type="button"
              className="fp-switch p28-view-toggle"
              aria-label={calendar ? "切换到项目时间线" : "切换到项目日历"}
              title={calendar ? "项目时间线" : "项目日历"}
              onClick={() => {
                goTo(
                  calendar
                    ? today
                    : (dayValue(model.local.calendarAnchor) ?? today)
                );
                setCalendar(v => !v);
              }}
            >
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="1.5" y="1.5" width="17" height="17" rx="1.5" />
                <path d="M4 6h11m-2.5-2 2.5 2-2.5 2M16 14H5m2.5-2L5 14l2.5 2" />
              </svg>
            </button>
          </header>
          {calendar ? (
            <div className="p28-calendar-heading">
              <h3 aria-live="polite" className="p18-calendar-month-title">
                {periodTitle}
              </h3>
            </div>
          ) : (
            <div className="fp-period-nav p3-timeline-toolbar p28-timeline-toolbar">
              <div className="fp-period-choose p3-period">
                <CalendarDays className="p28-calendar-icon" size={16} />
                <strong aria-live="polite">{periodTitle}</strong>
                <button
                  type="button"
                  className="p28-period-button"
                  aria-label="上一时间段"
                  onClick={() => move(-1)}
                >
                  <ChevronLeft size={17} />
                </button>
                <button
                  type="button"
                  className="p28-period-button"
                  aria-label="下一时间段"
                  onClick={() => move(1)}
                >
                  <ChevronRight size={17} />
                </button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => goTo(today, true)}
                >
                  {calendar || scale === "年"
                    ? "回到本月"
                    : scale === "月"
                      ? "回到本周"
                      : "回到今天"}
                </Button>
              </div>
              {!calendar && (
                <div
                  className="fp-segment p1-segments"
                  role="tablist"
                  aria-label="项目时间线视图"
                >
                  {(["周", "月", "年"] as const).map(s => (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={scale === s}
                      key={s}
                      onClick={() => {
                        if (s !== scale) {
                          goTo(focusDay);
                          setScale(s);
                        }
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {calendar ? (
            <MonthCalendar
              key={navigation.revision}
              model={model}
              today={today}
              anchor={navigation.day}
              onFirstDay={setFirstDay}
              open={setDrill}
            />
          ) : (
            <Timeline
              key={navigation.revision}
              model={model}
              today={today}
              anchor={navigation.day}
              centerCurrent={navigation.centerCurrent}
              onFirstDay={setFirstDay}
              scale={scale}
              open={setDrill}
            />
          )}
        </section>
        <section className="fp-panel p1-panel p30-stage-progress">
          <div className="p1-panel-heading">
            <h2>阶段与完成情况</h2>
          </div>
          <div className="p30-stage-list">
            {model.groups.map(group => {
              const isOpen = expanded.includes(group.stage);
              return (
                <article key={group.stage} className="fp-phase p30-stage-card">
                  <button
                    type="button"
                    className="fp-phase-toggle p30-stage-header"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpanded(old =>
                        isOpen
                          ? old.filter(s => s !== group.stage)
                          : [...old, group.stage]
                      )
                    }
                  >
                    <span className="p30-stage-name">{group.stage}</span>
                    <span className="p31-stage-controls">
                      <ChevronDown
                        size={17}
                        className={
                          "p30-stage-arrow" + (isOpen ? " is-open" : "")
                        }
                      />
                      <span
                        className="fp-ring p30-progress-ring"
                        role="progressbar"
                        aria-label={group.stage + "完成进度"}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={group.percent}
                      >
                        <svg
                          viewBox="0 0 52 52"
                          width="52"
                          height="52"
                          aria-hidden="true"
                        >
                          <circle
                            cx="26"
                            cy="26"
                            r="21"
                            fill="none"
                            stroke="#e6edf2"
                            strokeWidth="6"
                          />
                          {!!group.percent && (
                            <circle
                              cx="26"
                              cy="26"
                              r="21"
                              fill="none"
                              stroke="#86ed29"
                              strokeWidth="6"
                              pathLength="100"
                              strokeDasharray={group.percent + " 100"}
                              strokeLinecap={
                                group.percent === 100 ? "butt" : "round"
                              }
                              transform="rotate(-90 26 26)"
                            />
                          )}
                        </svg>
                        <span className="p30-progress-value">
                          {group.percent}%
                        </span>
                      </span>
                    </span>
                  </button>
                  {isOpen && (
                    <PlanEntrance
                      className="fp-phase-content p30-stage-body"
                      items=".p30-stage-requirement"
                    >
                      {group.rows.length ? (
                        group.rows.map(req => (
                          <button
                            type="button"
                            key={req.id}
                            className="p30-stage-requirement"
                            onClick={() => void jump(req.id, req.title)}
                          >
                            <span className="p30-stage-requirement-title">
                              {req.title}
                            </span>
                            {requirementStatus(
                              model.byRequirement.get(req.id) ?? []
                            ) === "done" && (
                              <span className="fp-finished p30-completed-badge">
                                已完成
                              </span>
                            )}
                          </button>
                        ))
                      ) : (
                        <p className="fp-empty">暂无需求</p>
                      )}
                    </PlanEntrance>
                  )}
                </article>
              );
            })}
          </div>
        </section>
        <Dialog
          open={!!drill}
          onOpenChange={open => {
            if (!open) closeDrill();
          }}
        >
          {drill && (
            <DialogContent
              className="fp-view fp-detail-dialog p1-dialog"
              aria-describedby={undefined}
            >
              <DialogHeader>
                <DialogTitle>
                  {drill.kind === "tasks" ? drill.label : drill.stage}
                </DialogTitle>
              </DialogHeader>
              <div className="fp-dialog-body p1-dialog-body">
                {drill.kind === "stage" ? (
                  <ReadonlyStageRequirements
                    stage={drill.stage}
                    model={model}
                  />
                ) : drill.compact ? (
                  <div className="p21-calendar-all-events">
                    {model.tasks
                      .filter(t => drill.itemIds.includes(t.id))
                      .map(task => (
                        <article key={task.id} className="p21-calendar-event">
                          <OwnerLine task={task} />
                          <p className="p19-calendar-task-title">
                            {task.title}
                          </p>
                        </article>
                      ))}
                  </div>
                ) : (
                  <div className="p37-daily-task-list">
                    <TaskCards
                      model={model}
                      tasks={model.tasks.filter(t =>
                        drill.itemIds.includes(t.id)
                      )}
                    />
                  </div>
                )}
              </div>
              <DialogFooter>
                <button className="p1-btn" type="button" onClick={closeDrill}>
                  关闭
                </button>
              </DialogFooter>
            </DialogContent>
          )}
        </Dialog>
      </PlanEntrance>
    </MemberColors.Provider>
  );
}
