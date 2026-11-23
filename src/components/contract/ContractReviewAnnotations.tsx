import { useId, useRef, useState, type ReactNode } from "react";
import { Check, Loader2, MessageSquare, Pencil, Sparkles, Undo2, X } from "lucide-react";
import type { ContractReviewAnnotation } from "@contracts/quoteContractReview";
import { isContractFactPlaceholder, locateQuote } from "@contracts/quoteContractReview";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { cn } from "@/lib/utils";
import { authorTone } from "./annotationAuthorTone";

export type AppliedAnnotation = {
  mode: "replace" | "append" | "chapter";
  suggestion: string;
  beforeText: string;
  afterText: string;
  /** 建议文字在替换/追加后的正文中的 occurrence（撤销时使用）。 */
  occurrence: number;
};

export type AnnotationApplyState = {
  canApply: boolean;
  hint?: string;
};

// 纯定位工具函数：要跨文件被 QuoteContract 调用，与组件同文件共用批注类型；
// 同 ProjectAiOrganizer 先例，按需豁免 Fast Refresh 粒度（与渲染行为无关）。
// eslint-disable-next-line react-refresh/only-export-components
export function annotationAnchor(text: string, baseline: string, { quote, occurrence }: ContractReviewAnnotation) {
  if (!quote.trim()) return null;
  // Changes can renumber identical quotes. Do not guess which occurrence the review meant.
  if (text !== baseline && (locateQuote(baseline, quote, 1) || locateQuote(text, quote, 1))) return null;
  return locateQuote(text, quote, occurrence);
}

/** 批注是否可以直接落到正文：无建议文字只提示；原文已变化则要求人工核对。 */
function annotationApplyState(text: string, annotation: ContractReviewAnnotation, applied?: AppliedAnnotation, baseline = text): AnnotationApplyState {
  if (applied) return { canApply: false, hint: "已采纳，可撤销修改" };
  if (!annotation.suggestion.trim()) return { canApply: false, hint: "仅提示风险，未提供可替换文字" };
  if (annotation.quote.trim()) {
    if (!annotationAnchor(text, baseline, annotation)) {
      return { canApply: false, hint: "原文位置已变化，可手写编辑整段条款" };
    }
    return { canApply: true };
  }
  return { canApply: true, hint: "将追加到本章末尾" };
}

const SEVERITY_LABEL = { "must-fix": "必改", suggest: "建议" } as const;

const HIGHLIGHT_CLASS = {
  "must-fix": "bg-zinc-50 text-zinc-900 decoration-red-300 hover:bg-zinc-100",
  suggest: "bg-zinc-50 text-zinc-900 decoration-zinc-300 hover:bg-zinc-100",
  applied: "bg-zinc-50 text-zinc-900 decoration-zinc-400 hover:bg-zinc-100",
} as const;

const MARKER_CLASS = {
  "must-fix": "bg-zinc-200 text-zinc-700",
  suggest: "bg-zinc-200 text-zinc-700",
  applied: "bg-zinc-800 text-white",
} as const;

const CHIP_CLASS = {
  "must-fix": "bg-white text-red-600 ring-zinc-200",
  suggest: "bg-zinc-50 text-zinc-600 ring-zinc-200",
  applied: "bg-zinc-100 text-zinc-700 ring-zinc-200",
} as const;

function splitParagraphs(text: string): string[] {
  return text.split(/\n+/).map(line => line.trim()).filter(Boolean);
}

function countOccurrences(text: string, fragment: string): number {
  let count = 0;
  while (count < 30 && locateQuote(text, fragment, count)) count += 1;
  return count;
}

type Placement = { paragraphIndex: number; annotation: ContractReviewAnnotation; start: number; end: number };

/** 把批注锚点映射到段落：按全文 occurrence 顺序跨段累计，处理重复占位符。 */
function buildPlacements(paragraphs: string[], annotations: ContractReviewAnnotation[], appliedBy: Record<string, AppliedAnnotation>): Placement[] {
  const placements: Placement[] = [];
  for (const annotation of annotations) {
    const applied = appliedBy[annotation.id];
    if (applied?.mode === "chapter") continue;
    const fragment = (applied ? applied.suggestion : annotation.quote).trim();
    const occurrence = applied ? applied.occurrence : annotation.occurrence;
    if (!fragment) continue;
    let running = 0;
    for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex += 1) {
      const count = countOccurrences(paragraphs[paragraphIndex], fragment);
      if (occurrence >= running && occurrence < running + count) {
        const location = locateQuote(paragraphs[paragraphIndex], fragment, occurrence - running);
        if (location) placements.push({ paragraphIndex, annotation, start: location.start, end: location.end });
        break;
      }
      running += count;
    }
  }
  return placements;
}

function ParagraphWithAnnotations({ line, placements, appliedBy, ordinals, onSelect }: {
  line: string;
  placements: Placement[];
  appliedBy: Record<string, AppliedAnnotation>;
  ordinals: Record<string, number>;
  onSelect: (annotationId: string) => void;
}) {
  const sorted = placements.slice().sort((a, b) => a.start - b.start);
  const segments: Array<{ key: string; text: string; annotation?: ContractReviewAnnotation; applied: boolean; start?: number; end?: number }> = [];
  let cursor = 0;
  for (const placement of sorted) {
    if (placement.start < cursor) continue;
    if (placement.start > cursor) segments.push({ key: `text-${cursor}`, text: line.slice(cursor, placement.start), applied: false });
    const applied = Boolean(appliedBy[placement.annotation.id]);
    segments.push({
      key: `${placement.annotation.id}-${placement.start}`,
      text: line.slice(placement.start, placement.end),
      annotation: placement.annotation,
      applied,
      start: placement.start,
      end: placement.end,
    });
    cursor = placement.end;
  }
  if (cursor < line.length) segments.push({ key: `text-${cursor}`, text: line.slice(cursor), applied: false });

  return (
    <>
      {segments.map(segment => {
        if (!segment.annotation) return <span key={segment.key}>{segment.text}</span>;
        const annotation = segment.annotation;
        const applied = segment.applied;
        const tone = applied ? "applied" : annotation.severity;
        return (
          <button
            key={segment.key}
            type="button"
            data-annotation-id={annotation.id}
            data-annotation-highlight="true"
            onClick={() => onSelect(annotation.id)}
            title={annotation.advice}
            className={cn(
              "box-decoration-clone rounded-sm px-0.5 text-left underline decoration-2 underline-offset-4 transition-colors print:bg-transparent print:no-underline",
              HIGHLIGHT_CLASS[tone],
            )}
          >
            {segment.text}
            <sup className={cn("ml-0.5 inline-flex min-w-[13px] items-center justify-center rounded-full px-0.5 text-[8.5px] font-semibold leading-[13px] align-super print:hidden", applied ? MARKER_CLASS.applied : cn(MARKER_CLASS[tone], authorTone(annotation.authors[0]?.colorKey).marker))}>
              {ordinals[annotation.id] ?? "?"}
            </sup>
          </button>
        );
      })}
    </>
  );
}

/** 只读正文 + 行内高亮；点击编号跳到右侧/下方批注卡。 */
export function AnnotatedClauseBody({ text, baseline, annotations, appliedBy, ordinals, onSelect }: {
  text: string;
  baseline: string;
  annotations: ContractReviewAnnotation[];
  appliedBy: Record<string, AppliedAnnotation>;
  ordinals: Record<string, number>;
  onSelect: (annotationId: string) => void;
}) {
  const paragraphs = splitParagraphs(text);
  const placements = buildPlacements(paragraphs, annotations.filter(annotation => {
    const applied = appliedBy[annotation.id];
    return applied ? applied.afterText === text : !!annotationAnchor(text, baseline, annotation);
  }), appliedBy);
  return (
    <div className="space-y-1.5 text-[13px] leading-7 text-zinc-700">
      {paragraphs.map((line, index) => {
        const paragraphPlacements = placements.filter(placement => placement.paragraphIndex === index);
        return (
          <p key={index} className={/^\d+[.、)）]/.test(line) ? "pl-5 -indent-5" : undefined}>
            {paragraphPlacements.length ? (
              <ParagraphWithAnnotations line={line} placements={paragraphPlacements} appliedBy={appliedBy} ordinals={ordinals} onSelect={onSelect} />
            ) : line}
          </p>
        );
      })}
    </div>
  );
}

/** 条款旁的批注栏：桌面在正文右侧，窄屏堆到正文下方，打印隐藏。 */
export function ClauseAnnotationRail({ clauseKey, count, children }: { clauseKey: string; count: number; children: ReactNode }) {
  return (
    <aside id={`contract-annotations-${clauseKey}`} className="mt-3 min-w-0 space-y-2 xl:mt-0 print:hidden">
      <header className="flex items-center gap-1.5 px-0.5 text-[11px] font-medium tracking-[0.04em] text-zinc-500">
        <MessageSquare className="size-3.5 text-red-500" aria-hidden />
        正文批注
        <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] tabular-nums text-zinc-600">{count}</span>
      </header>
      {children}
    </aside>
  );
}

/** 单条批注卡：原文/建议 + 采纳、撤销修改、重新生成、撤回。 */
export function AnnotationCard({ annotation, ordinal, clauseLabel, text, baseline, applied, canEdit, isMine, pending, aiBusy, status, error, onApply, onUndo, onRegenerate, onDismiss }: {
  annotation: ContractReviewAnnotation;
  ordinal: number;
  clauseLabel: string;
  text: string;
  baseline: string;
  applied?: AppliedAnnotation;
  canEdit: boolean;
  /** 当前用户是否参与过这条批注的审查；只有本人批注才显示 AI 换一版。 */
  isMine: boolean;
  pending: boolean;
  aiBusy: boolean;
  status?: string;
  error?: string;
  onApply: (edit?: { mode: "replace" | "append" | "chapter"; value: string; originalText: string }) => boolean;
  onUndo: () => void;
  onRegenerate: () => void;
  onDismiss: () => void;
}) {
  const [editor, setEditor] = useState<{ value: string; mode: "replace" | "append" | "chapter"; originalText: string } | null>(null);
  const [applyFailed, setApplyFailed] = useState(false);
  const editorId = useId();
  const editorInput = useRef<HTMLTextAreaElement>(null);
  const editorHeading = useRef<HTMLDivElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLElement>(null);
  const state = annotationApplyState(text, annotation, applied, baseline);
  const needsFact = isContractFactPlaceholder(annotation.quote);
  const anchor = annotationAnchor(text, baseline, annotation);
  const editChapter = !anchor || (needsFact && !!locateQuote(text, annotation.quote, 1));
  const closeEditor = () => { setEditor(null); setApplyFailed(false); };
  const startEditing = (trigger: HTMLButtonElement, fromSuggestion = false) => {
    editTrigger.current = trigger;
    setApplyFailed(false);
    setEditor({
      mode: fromSuggestion ? (needsFact ? "chapter" : "append") : editChapter ? "chapter" : "replace", originalText: text,
      value: fromSuggestion ? annotation.suggestion : editChapter ? (needsFact && annotation.suggestion ? annotation.suggestion : text) : state.canApply ? annotation.suggestion : needsFact ? "" : text.slice(anchor!.start, anchor!.end),
    });
  };
  const editLabel = editor?.mode === "chapter" ? "编辑整段条款" : editor?.mode === "append" ? "追加到条款末尾" : "替换为";
  const maxLength = annotation.clauseKey === "serviceTerm" ? 4000 : 8000;
  const reference = editor?.mode === "replace" ? annotation.quote : editor?.originalText;
  const referenceText = (
    <>
      <p className="text-xs font-medium text-zinc-800">批注</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-6 text-zinc-700">{annotation.advice}</p>
      <p className="mt-4 text-xs font-medium text-zinc-800">{editor?.mode === "replace" ? "原文片段" : "当前条款"}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-6 text-zinc-700">{reference || "暂无条款正文"}</p>
    </>
  );
  const tone = applied ? "applied" : annotation.severity;
  const annotationTone = authorTone(annotation.authors[0]?.colorKey);
  return (
    <article
      ref={card}
      tabIndex={-1}
      id={`contract-annotation-${annotation.id}`}
      data-annotation-card={annotation.id}
      className={cn("contract-rise scroll-mt-24 rounded-lg border border-zinc-200 border-l-2 bg-white px-3 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)]", applied ? "border-l-zinc-300" : annotationTone.border)}
    >
      <div className="flex items-start gap-2">
        <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums", applied ? MARKER_CLASS.applied : cn(MARKER_CLASS[tone], annotationTone.marker))}>
          {applied ? <Check className="size-3" aria-hidden /> : ordinal}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset", CHIP_CLASS[tone])}>
              {applied ? "已写入" : SEVERITY_LABEL[annotation.severity]}
            </span>
            <span className="truncate text-[10px] text-zinc-400">{clauseLabel}</span>
          </div>
          <p className="mt-1.5 text-[12px] leading-5 text-zinc-700">{annotation.advice}</p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          disabled={pending || Boolean(applied)}
          title={applied ? "请先撤销修改，再撤回批注" : "撤回这条批注"}
          aria-label="撤回这条批注"
          className="mt-0.5 rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-1">
        {annotation.authors.length === 0 && <span className="rounded-full bg-zinc-50 px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-400 ring-1 ring-inset ring-zinc-200">未记录批注人</span>}
        {annotation.authors.map(author => {
          const tone = authorTone(author.colorKey);
          return (
            <span key={author.userId} data-author-id={author.userId} data-author-color={author.colorKey} className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ring-1 ring-inset", tone.chip)}>
              <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden />
              {author.name}
            </span>
          );
        })}
        {annotation.stale && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-700 ring-1 ring-inset ring-amber-100">旧版本</span>}
      </div>

      {annotation.quote && (
        <div className="mt-2 rounded-md border border-zinc-200 bg-zinc-50/70 px-2.5 py-2">
          <p className="text-[9.5px] font-medium tracking-[0.1em] text-zinc-400">原文</p>
          <p className="mt-0.5 line-clamp-4 text-[11.5px] leading-5 text-zinc-600" title={annotation.quote}>{annotation.quote}</p>
        </div>
      )}
      {(applied || annotation.suggestion) && (
        <div className="mt-1.5 rounded-md border border-zinc-200 bg-zinc-50/50 px-2.5 py-2">
          <p className="text-[9.5px] font-medium tracking-[0.1em] text-zinc-600">{applied ? "已替换为" : "建议改为"}</p>
          <p className="mt-0.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11.5px] leading-5 text-zinc-800">{applied?.suggestion ?? annotation.suggestion}</p>
          {canEdit && !applied && !annotation.quote && <button type="button"
            className="mt-1 text-[11px] font-medium text-zinc-600 underline underline-offset-2 hover:text-red-700"
            onClick={event => startEditing(event.currentTarget, true)}>编辑这版建议</button>}
        </div>
      )}

      {applied && (
        <p className="mt-2 text-[11px] leading-4 text-zinc-600">
          已写入正文{applied.mode === "append" ? "（追加到本章末尾）" : ""}，保存后生效。
        </p>
      )}
      {error && !editor && <p role="alert" className="mt-2 text-[11px] leading-4 text-red-600">{error}</p>}
      {!error && canEdit && !applied && (needsFact || (!state.canApply && annotation.quote && !anchor)) && (
        <p className="mt-2 text-[11px] leading-4 text-zinc-600">{needsFact ? (annotation.suggestion ? "AI 已给出表述，日期等事实请核对后写入。" : "缺少实际日期或约定信息，请手写填写。") : state.hint}</p>
      )}
      {!error && !applied && state.hint && state.canApply && (
        <p className="mt-2 text-[11px] leading-4 text-zinc-400">{state.hint}</p>
      )}
      {!canEdit && !applied && <p className="mt-2 text-[11px] leading-4 text-zinc-400">正文当前只读，无法直接采纳。</p>}
      {pending && <p role="status" className="mt-2 text-[11px] leading-4 text-zinc-500">{status} · 可同时手写修改</p>}

      <Dialog open={!!editor && canEdit && !applied} onOpenChange={open => { if (!open) closeEditor(); }}>
        <QuoteDialogContent
          className="flex h-[calc(100dvh_-_1.5rem)] w-[calc(100%_-_1.5rem)] flex-col gap-3 p-4 sm:h-[min(44rem,calc(100dvh_-_3rem))] sm:w-[calc(100%_-_3rem)] sm:max-w-5xl sm:gap-4 sm:p-6 [@media(max-height:640px)]:gap-2 [@media(max-height:640px)]:py-3 print:hidden"
          onOpenAutoFocus={event => {
            event.preventDefault();
            (window.matchMedia("(pointer: coarse)").matches ? editorHeading.current : editorInput.current)?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            (editTrigger.current?.isConnected ? editTrigger.current : card.current)?.focus({ preventScroll: true });
          }}
          onInteractOutside={event => event.preventDefault()}
        >
          {editor && <>
            <div ref={editorHeading} tabIndex={-1} className="shrink-0 outline-none">
              <QuoteDialogHeader icon={Pencil} title="编辑合同批注" className="pr-8 text-left"
                description={`${clauseLabel} · ${editLabel} · 修改写入草稿，保存正文后生效`} />
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-4 [@media(max-height:640px)]:gap-2">
              <aside aria-label="批注与原文" className="hidden min-h-0 overflow-y-auto rounded-xl border border-zinc-200 bg-zinc-50 p-4 md:block">
                {referenceText}
              </aside>
              <details className="shrink-0 rounded-lg border border-zinc-200 bg-zinc-50 md:hidden">
                <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-zinc-700">查看批注与原文</summary>
                <div className="max-h-[min(9rem,24dvh)] overflow-y-auto px-3 pb-3">{referenceText}</div>
              </details>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
                <div className="flex shrink-0 items-center justify-between gap-3">
                  <label htmlFor={editorId} className="text-sm font-semibold text-zinc-900">{editLabel}</label>
                  <span className="shrink-0 text-xs tabular-nums text-zinc-500">{editor.value.length} / {maxLength}</span>
                </div>
                <Textarea ref={editorInput} id={editorId} value={editor.value} maxLength={maxLength}
                  className="field-sizing-fixed min-h-0 flex-1 resize-none overflow-y-auto rounded-xl border-zinc-200 bg-white px-3 py-3 text-base leading-7 focus-visible:border-red-300 focus-visible:ring-red-100 sm:px-4 md:text-[15px]"
                  placeholder="输入要写入正文的内容"
                  onChange={event => { setEditor({ ...editor, value: event.target.value }); setApplyFailed(false); }} />
                {applyFailed && error && <p role="alert" className="shrink-0 text-xs leading-5 text-red-600">{error}</p>}
              </div>
            </div>
            <QuoteDialogFooter className="mt-0 shrink-0 pt-3 [@media(max-height:640px)]:pt-2">
              <Button variant="outline" onClick={closeEditor}>取消手写</Button>
              <Button disabled={!editor.value.trim()} onClick={() => {
                if (onApply(editor)) closeEditor();
                else setApplyFailed(true);
              }}>写入正文草稿</Button>
            </QuoteDialogFooter>
          </>}
        </QuoteDialogContent>
      </Dialog>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {applied ? (
          <Button size="sm" variant="outline" className="h-7 px-2.5 text-[11px]" onClick={onUndo}>
            <Undo2 className="size-3" aria-hidden /> 撤销修改
          </Button>
        ) : canEdit && !editor && state.canApply && !needsFact && (
          <Button
            size="sm"
            className="h-7 px-2.5 text-[11px]"
            onClick={() => onApply()}
            title={state.canApply ? "把建议写入合同正文（仍需保存）" : state.hint}
          >
            <Check className="size-3" aria-hidden /> 采纳建议
          </Button>
        )}
        {canEdit && !applied && <Button size="sm" variant={state.canApply && !needsFact ? "outline" : "default"} className="h-7 px-2.5 text-[11px]" onClick={event => startEditing(event.currentTarget)}>
          <Pencil className="size-3" aria-hidden /> 手写修改
        </Button>}
        {canEdit && !applied && isMine && (!annotation.quote || anchor) && <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5 text-[11px]"
          onClick={onRegenerate}
          disabled={aiBusy}
          title="仅为这一条批注生成修改建议"
        >
          {pending ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Sparkles className="size-3" aria-hidden />}
          {pending ? "AI 起草中…" : annotation.suggestion ? "AI 换一版" : "AI 起草"}
        </Button>}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[11px] text-zinc-500"
          onClick={onDismiss}
          disabled={pending || Boolean(applied)}
        >
          撤回
        </Button>
      </div>
    </article>
  );
}
