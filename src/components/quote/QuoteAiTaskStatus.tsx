import { useId } from "react";
import { ChevronDown, X } from "lucide-react";

type QuoteAiTaskState = {
  isPending: boolean;
  status: string;
  stale?: boolean;
  error?: Error | null;
  data?: unknown;
  input?: unknown;
  progressText?: string;
  cancel: () => Promise<void>;
};

/** 留档插画：报价单 + 回旋转头 + 星火；只取红白灰，装饰元素对读屏隐藏。 */
function NoticeMark({ running, className }: { running?: boolean; className?: string }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg viewBox="0 0 40 40" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient
          id={`ai-note-bg-${rawId}`}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(11 8) scale(40 40)"
        >
          <stop stopColor="#FEE2E2" />
          <stop offset="1" stopColor="#FFF7F7" />
        </radialGradient>
      </defs>
      <rect width="40" height="40" rx="13" fill={`url(#ai-note-bg-${rawId})`} />
      <rect x="0.5" y="0.5" width="39" height="39" rx="12.5" stroke="#FECACA" strokeOpacity="0.9" />
      <g transform="rotate(-5 17 19)">
        <rect x="9.6" y="8" width="16" height="21" rx="4" fill="#FFFFFF" stroke="#FCA5A5" strokeWidth="1.2" />
        <rect x="13.2" y="13" width="7.4" height="2.2" rx="1.1" fill="#DC2626" opacity="0.72" />
        <rect x="13.2" y="17.6" width="9.6" height="1.6" rx="0.8" fill="#E4E4E7" />
        <rect x="13.2" y="21" width="6.4" height="1.6" rx="0.8" fill="#E4E4E7" />
      </g>
      <g
        className={running ? "animate-spin motion-reduce:animate-none [animation-duration:2.6s]" : undefined}
        style={running ? { transformBox: "view-box", transformOrigin: "27px 26px" } : undefined}
      >
        <circle cx="27" cy="26" r="5.7" fill="#FFFFFF" stroke="#FECACA" strokeWidth="1.1" />
        <path d="M25.4 23.3a4.4 4.4 0 1 1-1.5 4.4" stroke="#DC2626" strokeWidth="1.3" strokeLinecap="round" />
        <path d="M25.3 21.4v2.2H23" stroke="#DC2626" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <path d="M31 7.4l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8Z" fill="#F87171" opacity="0.75" />
    </svg>
  );
}

/** 卡片右上的点阵渐隐底纹：把整行留白做得像“留档抽屉”，不抢正文。 */
function NoticePattern({ className }: { className?: string }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg viewBox="0 0 200 120" fill="none" preserveAspectRatio="xMaxYMin slice" aria-hidden className={className}>
      <defs>
        <pattern id={`ai-note-dots-${rawId}`} width="15" height="15" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#FCA5A5" />
        </pattern>
        <linearGradient id={`ai-note-fade-${rawId}`} x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.62" stopColor="#FFFFFF" stopOpacity="0.9" />
          <stop offset="1" stopColor="#FFFFFF" />
        </linearGradient>
        <mask id={`ai-note-mask-${rawId}`}>
          <rect width="200" height="120" fill={`url(#ai-note-fade-${rawId})`} />
        </mask>
      </defs>
      <rect width="200" height="120" fill={`url(#ai-note-dots-${rawId})`} mask={`url(#ai-note-mask-${rawId})`} opacity="0.5" />
    </svg>
  );
}

/** 旧结果按句号断行，长段落变成可扫读的短句；单句保持整段。 */
function archiveLines(text: string): string[] {
  return text
    .split(/\n+/)
    .map(segment => segment.trim())
    .filter(Boolean)
    .flatMap(segment => {
      if (segment.length < 90) return [segment];
      const sentences = segment.match(/[^。！？]+(?:。|！|？)/g) ?? [];
      const tail = segment.slice(sentences.join("").length).trim();
      return [...sentences.map(sentence => sentence.trim()), ...(tail ? [tail] : [])].filter(Boolean);
    });
}

function ArchiveText({ text, small = false }: { text: string; small?: boolean }) {
  const lines = archiveLines(text);
  if (lines.length <= 1) {
    return <p className={`whitespace-pre-wrap ${small ? "text-[11px] leading-5" : "text-[12px] leading-6"} text-zinc-700`}>{text}</p>;
  }
  return (
    <ul className={small ? "space-y-1" : "space-y-1.5"}>
      {lines.map((line, index) => (
        <li key={index} className="flex gap-2">
          <span className={`${small ? "mt-[7px]" : "mt-[9px]"} size-1.5 shrink-0 rounded-full bg-red-300/80`} aria-hidden />
          <span className={`min-w-0 flex-1 break-words ${small ? "text-[11px] leading-5" : "text-[12px] leading-6"} text-zinc-700`}>{line}</span>
        </li>
      ))}
    </ul>
  );
}

function OriginalInput({ text, small = false }: { text: string; small?: boolean }) {
  return (
    <div className={`border-b border-zinc-100 bg-zinc-50/60 px-3 ${small ? "py-2" : "py-2.5"}`}>
      <p className="text-[10px] font-medium tracking-[0.08em] text-zinc-400">原始输入</p>
      <p className={`mt-1 whitespace-pre-wrap break-words ${small ? "text-[10.5px] leading-4" : "text-[11px] leading-5"} text-zinc-600`}>{text}</p>
    </div>
  );
}

function SummaryRow({ small = false, label, hint }: { small?: boolean; label: string; hint?: string }) {
  return (
    <summary className={`flex cursor-pointer list-none items-center gap-1.5 rounded-lg border border-zinc-200/60 bg-white/60 text-zinc-600 transition-colors hover:border-red-100 hover:bg-white hover:text-zinc-900 [&::-webkit-details-marker]:hidden ${small ? "px-2 py-1.5 text-[10.5px]" : "px-2.5 py-1.5 text-[11px] font-medium"}`}>
      <ChevronDown className={`${small ? "size-3" : "size-3.5"} shrink-0 text-zinc-400 transition-transform group-open:rotate-180 motion-reduce:transition-none`} aria-hidden />
      <span className="font-medium">{label}</span>
      {hint && <span className={`ml-auto shrink-0 font-normal text-zinc-400 ${small ? "text-[9.5px]" : "text-[10px]"}`}>{hint}</span>}
    </summary>
  );
}

export function QuoteAiTaskStatus({ task, compact = false }: { task: QuoteAiTaskState; compact?: boolean }) {
  if (!task.isPending && !task.stale && !task.error) return null;
  const result = task.data as Record<string, unknown> | undefined;
  const input = task.input as Record<string, unknown> | undefined;
  const section = result?.sections as Record<string, unknown> | undefined;
  const oldText = [result?.suggestion, result?.note, result?.reply, result?.text, section?.conclusion,
    ...(Array.isArray(result?.sentences) ? result.sentences : []),
    ...(Array.isArray(result?.warnings) ? result.warnings : []),
    ...(Array.isArray(section?.mustFix) ? section.mustFix : []),
    ...(Array.isArray(section?.missing) ? section.missing : []),
    ...(Array.isArray(section?.nextSteps) ? section.nextSteps : []),
  ].filter((value): value is string => typeof value === "string").join("\n");
  const originalText = [input?.instruction, input?.text, input?.requirement].find(value => typeof value === "string");
  const stale = Boolean(task.stale);
  // compact：FDE 助手弹窗不显示“后台生成中/取消本次生成”条；仅在恢复出旧结果时保留可展开的留档，
  // 生成中的提示交给对话里的“正在思考”气泡，终止交给输入框右侧的图标按钮。
  if (compact) {
    if (!stale || !oldText) return null;
    return (
      <div role="status" aria-live="polite" className="mx-3 mt-2 overflow-hidden rounded-2xl border border-red-100/80 bg-gradient-to-br from-red-50/80 via-white to-white shadow-[0_1px_2px_rgba(24,24,27,0.04)]">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
            <NoticeMark className="size-8 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-semibold leading-4 text-zinc-900">上次 AI 结果已留档</span>
              <span className="mt-0.5 block text-[10px] leading-4 text-zinc-500">不会应用到当前内容，点开只作核对</span>
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-zinc-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
          </summary>
          <div className="overflow-hidden border-t border-red-100/70">
            {typeof originalText === "string" && <OriginalInput text={originalText} small />}
            <div className="max-h-56 overflow-y-auto bg-white/70 px-3 py-2">
              <ArchiveText text={oldText} small />
            </div>
          </div>
        </details>
      </div>
    );
  }

  const runningTitle = (status: string) => {
    if (/保存|准备/.test(status)) return "正在准备 AI 任务";
    if (/排队/.test(status)) return "AI 任务已排队";
    if (/恢复连接/.test(status)) return "正在恢复连接";
    return "AI 正在生成";
  };
  const title = stale
    ? (task.isPending ? "输入已变化，后台仍在生成" : "输入已更新，上次 AI 结果已留档")
    : (task.isPending ? runningTitle(task.status) : "AI 任务未完成");
  const subtitle = stale
    ? (task.isPending ? "旧结果只作核对，不会应用到当前内容。" : "不会应用到当前内容；基于当前内容重新生成即可。")
    : (task.isPending
      ? (/后台生成中|可以离开或刷新/.test(task.status) ? "结果会保存在后台，离开或刷新后回来仍可继续查看。" : task.status)
      : task.status);
  const tone = stale
    ? "border-red-100/80 bg-gradient-to-br from-red-50/60 via-white to-white"
    : (task.error ? "border-red-200/70 bg-red-50/50" : "border-zinc-200/80 bg-white");
  const pill = stale
    ? (task.isPending ? "生成中" : "留档")
    : (task.isPending ? "生成中" : "未完成");

  return (
    <div role="status" aria-live="polite" className={`relative isolate my-2 overflow-hidden rounded-xl border px-3.5 py-3 shadow-[0_1px_2px_rgba(24,24,27,0.04)] ${tone}`}>
      <NoticePattern className="pointer-events-none absolute -right-8 -top-10 hidden h-[140%] w-56 opacity-70 sm:block" />
      <div className="relative flex items-start gap-3">
        <NoticeMark running={task.isPending} className="size-10 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[12.5px] font-semibold leading-5 text-zinc-900">{title}</span>
            <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${stale ? "bg-red-100/70 text-red-700" : task.error ? "bg-red-100 text-red-700" : "bg-zinc-100 text-zinc-600"}`}>
              <span className={`size-1.5 rounded-full ${task.isPending ? "animate-pulse bg-red-500" : stale ? "bg-red-400" : "bg-zinc-400"} motion-reduce:animate-none`} aria-hidden />
              {pill}
            </span>
            {task.isPending && <button type="button" className="ml-auto inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-white/70 hover:text-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-200" onClick={() => { void task.cancel().catch(() => {}); }}><X className="size-3" aria-hidden />取消生成</button>}
          </div>
          <p className="mt-0.5 text-[11px] leading-5 text-zinc-600">{subtitle}</p>

          {!stale && task.progressText && (
            <details open className="group mt-2 w-full">
              <SummaryRow label="查看 AI 输出" hint="尚未完成校验" />
              <div className="mt-1.5 max-h-64 overflow-y-auto rounded-lg border border-zinc-200/70 bg-white/80 px-3 py-2.5">
                <p className="whitespace-pre-wrap break-words text-[11.5px] leading-6 text-zinc-600">{task.progressText}</p>
              </div>
            </details>
          )}

          {stale && oldText && (
            <details className="group mt-2 w-full">
              <SummaryRow label="查看上次结果" hint="不会应用到当前内容" />
              <div className="mt-1.5 overflow-hidden rounded-lg border border-zinc-200/70 bg-white/80">
                {typeof originalText === "string" && <OriginalInput text={originalText} />}
                <div className="max-h-60 overflow-y-auto px-3 py-2.5">
                  <ArchiveText text={oldText} />
                </div>
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
