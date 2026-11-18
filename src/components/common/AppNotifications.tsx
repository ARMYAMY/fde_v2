import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, CircleAlert, Info, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type NotifyTone = "success" | "error" | "info";

export type NotifyOptions = {
  title: ReactNode;
  description?: ReactNode;
  tone?: NotifyTone;
  /** 图标默认按语义取，可在同类提示里换成更贴切的线性图标。 */
  icon?: LucideIcon;
  /** 展示时长；0 表示不自动消失。默认成功/信息 3.6s、失败 6s。 */
  durationMs?: number;
  /** 相同 dedupeKey 的提示只保留一条，并重置倒计时，避免重复弹窗。 */
  dedupeKey?: string;
};

export type NotifyApi = {
  notify: (options: NotifyOptions) => void;
  success: (title: ReactNode, description?: ReactNode, options?: Partial<NotifyOptions>) => void;
  error: (title: ReactNode, description?: ReactNode, options?: Partial<NotifyOptions>) => void;
  info: (title: ReactNode, description?: ReactNode, options?: Partial<NotifyOptions>) => void;
  dismissAll: () => void;
};

type ToastRecord = Required<Pick<NotifyOptions, "title" | "tone" | "durationMs">> & {
  id: number;
  description?: ReactNode;
  icon?: LucideIcon;
  dedupeKey?: string;
  version: number;
  leaving: boolean;
};

const NotifyContext = createContext<NotifyApi | null>(null);

const TONE_STYLE: Record<NotifyTone, { icon: LucideIcon; box: string; progress: string }> = {
  success: { icon: CheckCircle2, box: "bg-emerald-50 text-emerald-600 ring-emerald-100", progress: "text-emerald-500/50" },
  error: { icon: CircleAlert, box: "bg-rose-50 text-rose-600 ring-rose-100", progress: "text-rose-500/50" },
  info: { icon: Info, box: "bg-red-50 text-red-600 ring-red-100", progress: "text-red-500/45" },
};

function defaultDuration(tone: NotifyTone) {
  return tone === "error" ? 6000 : 3600;
}

/** 单条提示：白底 hairline 卡片、品牌语义图标盒、悬停暂停倒计时；退场先淡出再卸载。 */
function ToastCard({ item, onDismiss }: { item: ToastRecord; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const [progressKey, setProgressKey] = useState(0);
  const remainingRef = useRef(item.durationMs);
  const startedAtRef = useRef(0);
  const tone = TONE_STYLE[item.tone];
  const Icon = item.icon ?? tone.icon;
  const timed = item.durationMs > 0;

  // 同一 dedupeKey 的提示被再次触发时，倒计时与进度条一起重置。
  useEffect(() => {
    remainingRef.current = item.durationMs;
    setProgressKey(value => value + 1);
  }, [item.version, item.durationMs]);

  useEffect(() => {
    if (!timed || paused) return;
    startedAtRef.current = performance.now();
    const timer = window.setTimeout(() => onDismiss(item.id), Math.max(0, remainingRef.current));
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(0, remainingRef.current - (performance.now() - startedAtRef.current));
    };
  }, [paused, timed, item.id, item.version, item.durationMs, onDismiss]);

  return (
    <div
      role={item.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        "pointer-events-auto relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white/[0.97]",
        "shadow-[0_14px_34px_-20px_rgba(24,24,27,0.45),0_1px_2px_rgba(24,24,27,0.04)] backdrop-blur-sm",
        item.leaving ? "app-toast-leave" : "app-toast-enter",
      )}
    >
      <div className="flex items-start gap-2.5 px-3.5 py-3 pr-2.5">
        <span
          aria-hidden
          className={cn("mt-px flex size-7 shrink-0 items-center justify-center rounded-lg ring-1", tone.box)}
        >
          <Icon className="size-3.5" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1 pt-px">
          <p className="text-[12.5px] font-medium leading-5 tracking-[-0.005em] text-zinc-900">{item.title}</p>
          {item.description && <p className="mt-0.5 text-[11.5px] leading-[1.55] text-zinc-500">{item.description}</p>}
        </div>
        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          aria-label="关闭通知"
          className="shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      {timed && (
        <span aria-hidden className={cn("absolute inset-x-0 bottom-0 h-0.5 origin-left", tone.progress)}>
          <span
            key={progressKey}
            className="app-toast-progress block h-full w-full origin-left bg-current"
            style={{ animationDuration: `${item.durationMs}ms`, animationPlayState: paused ? "paused" : "running" }}
          />
        </span>
      )}
    </div>
  );
}

/** 全站统一通知中心：右上角堆叠、最多 3 条、相同提示合并、悬停暂停、打印隐藏。 */
export function NotificationProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const idRef = useRef(0);
  const leavingTimers = useRef(new Set<number>());

  const remove = useCallback((id: number) => {
    setToasts(list => list.map(item => (item.id === id ? { ...item, leaving: true } : item)));
    if (leavingTimers.current.has(id)) return;
    leavingTimers.current.add(id);
    window.setTimeout(() => {
      leavingTimers.current.delete(id);
      setToasts(list => list.filter(item => item.id !== id));
    }, 160);
  }, []);

  const dismissAll = useCallback(() => {
    setToasts(list => list.map(item => ({ ...item, leaving: true })));
    window.setTimeout(() => setToasts([]), 160);
  }, []);

  const notify = useCallback((options: NotifyOptions) => {
    const tone = options.tone ?? "info";
    const durationMs = options.durationMs ?? defaultDuration(tone);
    const dedupeKey =
      options.dedupeKey ??
      (typeof options.title === "string" && options.title.trim() ? `${tone}:${options.title.trim()}` : undefined);
    setToasts(list => {
      if (dedupeKey) {
        const existing = list.find(item => item.dedupeKey === dedupeKey && !item.leaving);
        if (existing) {
          return list.map(item =>
            item.id === existing.id
              ? {
                  ...item,
                  title: options.title,
                  description: options.description,
                  icon: options.icon ?? item.icon,
                  tone,
                  durationMs,
                  version: item.version + 1,
                }
              : item,
          );
        }
      }
      const next: ToastRecord = {
        id: ++idRef.current,
        title: options.title,
        description: options.description,
        tone,
        icon: options.icon,
        durationMs,
        dedupeKey,
        version: 0,
        leaving: false,
      };
      return [...list, next].slice(-3);
    });
  }, []);

  const api = useMemo<NotifyApi>(
    () => ({
      notify,
      success: (title, description, options) => notify({ ...options, title, description, tone: "success" }),
      error: (title, description, options) => notify({ ...options, title, description, tone: "error" }),
      info: (title, description, options) => notify({ ...options, title, description, tone: "info" }),
      dismissAll,
    }),
    [notify, dismissAll],
  );

  return (
    <NotifyContext.Provider value={api}>
      {children}
      {createPortal(
        <div
          aria-label="系统通知"
          className="pointer-events-none fixed right-3 top-[68px] z-[70] flex w-[min(22.5rem,calc(100vw-1.5rem))] flex-col gap-2 print:hidden sm:right-4"
        >
          {toasts.map(item => (
            <ToastCard key={item.id} item={item} onDismiss={remove} />
          ))}
        </div>,
        document.body,
      )}
    </NotifyContext.Provider>
  );
}

export function useNotify() {
  const api = useContext(NotifyContext);
  if (!api) throw new Error("useNotify 必须在 NotificationProvider 内使用");
  return api;
}
