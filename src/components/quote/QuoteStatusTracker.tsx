import { useRef, useState } from "react";
import { AlertCircle, ArrowRight, CalendarClock, Check, ChevronDown, Clock, Loader2, Mail, PartyPopper, TrendingDown, History } from "lucide-react";
import { QUOTE_STATUS_LABELS, QUOTE_STATUS_TRANSITIONS, type QuoteStatus } from "@contracts/quote";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { formatDateTime } from "@/lib/quote";
import { cn } from "@/lib/utils";
import type { KbReviewFinding } from "../../../api/services/openjiuwenKbActions";

type StatusEvent = { id: number; createdAt: string | Date | null; actorName?: string | null; actorUsername?: string | null; note?: string | null; summary?: string | null; from?: QuoteStatus };

export type QuoteApprovalGate = {
  requiresApproval: boolean;
  costUnknown: boolean;
  belowMarginFloor: boolean;
  reasons: Array<"amount" | "discount" | "low_margin" | "below_redline" | "cost_unknown">;
  approved: boolean;
  approvedBy: number | null;
  canExport: boolean;
};

type Props = {
  quoteId: number;
  currentRevisionNo?: number;
  status: QuoteStatus;
  approvalGate: QuoteApprovalGate | null;
  canApprove: boolean;
  approvalAssigneeName?: string | null;
  canEdit: boolean;
  isPending: boolean;
  error?: string;
  updatedAt: string | Date | null;
  lastEventAt?: string | Date | null;
  events: StatusEvent[];
  ruleFindings?: KbReviewFinding[];
  onViewChecks?: () => void;
  onPrepareChange?: () => void;
  onChange: (input: { status: QuoteStatus; note?: string; returnApproval?: true }) => void;
};

const MAIN_FLOW: QuoteStatus[] = ["draft", "sent", "accepted", "archived"];
const STAGE_LABEL = QUOTE_STATUS_LABELS;
const ACTION_LABEL: Record<QuoteStatus, string> = {
  draft: "退回草稿",
  pending_approval: "提交审批",
  approved: "批准报价",
  sent: "标记已发送",
  accepted: "标记已成交",
  rejected: "标记已拒绝",
  expired: "标记已过期",
  archived: "归档报价",
};
const STAGE_ICON: Record<QuoteStatus, typeof Mail> = { draft: Clock, sent: Mail, accepted: PartyPopper, archived: Check, rejected: TrendingDown, expired: CalendarClock, pending_approval: Clock, approved: Check };
const NEXT_HINT: Partial<Record<QuoteStatus, string>> = {
  pending_approval: "提交后会生成审批待办，批准后由销售发送。",
  approved: "批准当前修订后，由销售发送给客户。",
  sent: "请确认报价已发给客户。确认后，系统会记录发送状态。",
  accepted: "请确认客户已接受这份报价。确认后，报价将锁定修订。",
  rejected: "记录本次报价被拒绝，可补充原因。",
  expired: "记录这份报价已超过有效期。",
  archived: "归档后，仍可查看报价单和进展记录。",
  draft: "退回草稿后，可以继续跟进或提交审批。",
};

function daysSince(date: string | Date): number {
  const ms = Date.now() - new Date(date).getTime();
  return Math.max(0, Math.floor(ms / 86_400_000));
}

function staleness(status: QuoteStatus, last: string | Date | null): { days: number; message: string } | null {
  if (!last || status === "accepted" || status === "archived") return null;
  const days = daysSince(last);
  if (status === "sent" && days >= 7) return { days, message: `已发送 ${days} 天没动静，跟一下？` };
  if (status === "draft" && days >= 14) return { days, message: `草稿放了 ${days} 天，还没发出去` };
  if (status === "rejected" && days >= 7) return { days, message: `丢单 ${days} 天未归档` };
  if (status === "expired" && days >= 7) return { days, message: `已过期 ${days} 天，可以归档了` };
  return null;
}

/** 主行动只展示当前可做的一步，审批只进入有风险报价的主线。 */
export function QuoteStatusTracker({ quoteId, currentRevisionNo, status, approvalGate, canApprove, approvalAssigneeName, canEdit, isPending, error, updatedAt, lastEventAt, events, ruleFindings, onViewChecks, onPrepareChange, onChange }: Props) {
  const [note, setNote] = useState("");
  const [acknowledgedFindings, setAcknowledgedFindings] = useState<string | null>(null);
  const [action, setAction] = useState<{ target: QuoteStatus; revisionNo?: number } | null>(null);
  const actionTrigger = useRef<HTMLElement | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const openingFromMenu = useRef(false);
  const needsApproval = Boolean(approvalGate?.requiresApproval && (status === "draft" || !approvalGate.approved));
  const costUnknown = approvalGate?.costUnknown === true;
  const nexts = (QUOTE_STATUS_TRANSITIONS[status] ?? []).filter(next => {
    if (costUnknown) return next === "draft" || next === "pending_approval";
    if (next === "approved") return canApprove;
    if (next === "pending_approval") return needsApproval;
    if (next === "sent") {
      if (!approvalGate) return false;
      return !needsApproval;
    }
    return true;
  });
  const primary = status === "pending_approval"
    ? nexts.find(next => next === "approved")
    : nexts[0];
  const alternatives = nexts.filter(next => next !== primary);
  const approvalFlow = approvalGate?.requiresApproval || approvalGate?.approved || status === "pending_approval" || status === "approved";
  const stages: QuoteStatus[] = approvalFlow ? ["draft", "pending_approval", "approved", "sent", "accepted", "archived"] : [...MAIN_FLOW];
  if (status === "rejected" || status === "expired") {
    const previous = events[0]?.from ?? "sent";
    const branchAt = Math.max(0, stages.indexOf(previous));
    stages.splice(branchAt + 1, stages.length, status);
  }
  const flow = stages.map(stage => {
    const index = stages.indexOf(stage);
    const currentIndex = stages.indexOf(status);
    const state = currentIndex > index ? "done" : currentIndex === index ? "current" : "todo";
    return { stage, state };
  });
  const stale = staleness(status, lastEventAt ?? updatedAt);
  const Icon = STAGE_ICON[status];
  const returning = status === "pending_approval" && canApprove && action?.target === "draft";
  const withdrawing = status === "pending_approval" && !canApprove && action?.target === "draft";
  const actionLabel = returning ? "退回修改" : withdrawing ? "撤回审批" : action && ACTION_LABEL[action.target];
  const actionHint = returning ? "退回后，销售可修改报价并重新提交审批。" : action && NEXT_HINT[action.target];
  const noteLabel = returning ? "退回原因（必填）" : action?.target === "approved" ? "审批说明（可选）"
    : action?.target === "sent" ? "发送渠道或备注（可选）"
    : action?.target === "rejected" ? "拒绝原因（可选）"
    : "备注（可选）";
  const riskReasons = [
    approvalGate?.reasons.includes("amount") ? "含税总额达到审批门槛" : "",
    approvalGate?.reasons.includes("below_redline") ? "真实毛利已跌破红线（红线一票否决）" : "",
    approvalGate?.reasons.includes("discount") ? "折扣超过审批阈值" : "",
    approvalGate?.belowMarginFloor || approvalGate?.reasons.includes("low_margin") ? "预计毛利低于红线" : "",
  ].filter(Boolean).join("、");
  const gateHint = costUnknown
    ? "成本待补全：内部成本尚不完整，只能保留草稿或提交待审批，管理员也不能批准、导出或生成合同。请先在新价目表补全成本，再创建新修订。"
    : !approvalGate
      ? "审批信息暂不可用，请刷新后核对，再发送或导出。"
      : status === "pending_approval"
        ? `${riskReasons ? `${riskReasons}。` : ""}${approvalAssigneeName ? `已指派给 ${approvalAssigneeName}。` : "待有权限的审批人领取。"}${canApprove ? "请核对当前修订并批准。" : "负责人暂不能批准、对外导出或生成合同。"}`
        : needsApproval
          ? `${riskReasons || "当前修订需要审批"}，请先提交审批，再由管理员批准发送；批准前不能对外导出或生成合同。`
          : approvalGate.approved
            ? "当前修订已获批准，可以发送、导出或生成合同；重新修订后审批失效。"
            : null;

  const versionChanged = action !== null && action.revisionNo !== currentRevisionNo;
  const pendingFindings = ruleFindings?.filter(finding => finding.severity !== "info") ?? [];
  const checkingBeforeSend = action?.target === "sent" && pendingFindings.length > 0;
  const checkVersion = JSON.stringify(pendingFindings);
  const acknowledged = acknowledgedFindings === checkVersion;
  const canAct = action?.target === "approved" || returning ? canApprove : canEdit;
  const canSubmit = action !== null && !versionChanged && canAct && !isPending &&
    nexts.includes(action.target) && (!checkingBeforeSend || acknowledged);

  function prepare(target: QuoteStatus, trigger: HTMLElement | null) {
    actionTrigger.current = trigger;
    onPrepareChange?.();
    setNote("");
    setAcknowledgedFindings(null);
    setAction({ target, revisionNo: currentRevisionNo });
  }

  return (
    <section data-testid="quote-status-tracker" data-status={status} aria-label="报价进展" className="rounded-2xl border border-zinc-200 bg-white print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600"><Icon className="size-3.5" aria-hidden /></span>
          <span className="text-sm font-medium text-zinc-900">报价进展</span>
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700">{STAGE_LABEL[status]}</span>
          {(status === "draft" || status === "pending_approval") && pendingFindings.length > 0 && (
            <Button type="button" variant="ghost" size="sm" className="h-7 rounded-full bg-zinc-100 px-2 text-xs text-zinc-700 hover:bg-zinc-200" onClick={onViewChecks}>
              {pendingFindings.length} 项待补
            </Button>
          )}
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2 text-xs text-zinc-600"><History className="size-3.5" aria-hidden />查看记录</Button>
            </DialogTrigger>
            <QuoteDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
              <QuoteDialogHeader
                icon={History}
                title="报价进展记录"
                description={<>{currentRevisionNo != null && `当前 v${currentRevisionNo} · `}更新于 {updatedAt ? formatDateTime(updatedAt) : "—"}</>}
              />
              <ol aria-label="报价状态步骤" className="flex flex-wrap items-center gap-x-1 gap-y-2 text-xs">
                {flow.map(({ stage, state }, index) => (
                  <li key={stage} className="flex items-center gap-1" aria-current={state === "current" ? "step" : undefined}>
                    {index > 0 && <span aria-hidden className="mx-1 h-px w-3 bg-zinc-200" />}
                    <span className={cn(
                      "flex items-center gap-1 rounded-full px-2 py-1",
                      state === "current" ? "bg-red-50 font-medium text-red-700" : "text-zinc-600",
                    )}>
                      {state === "done" && <Check className="size-3" aria-hidden />}
                      {STAGE_LABEL[stage]}
                    </span>
                  </li>
                ))}
              </ol>
              {!events.length ? <p className="border-t border-zinc-100 pt-4 text-sm text-zinc-500">暂无流转记录</p> : (
                <ol aria-label="流转时间线" className="divide-y divide-zinc-100 border-t border-zinc-100">
                  {events.map(event => (
                    <li key={event.id} className="py-3">
                      <p className="break-words text-sm text-zinc-800">{event.summary ?? "状态更新"}</p>
                      <p className="mt-0.5 text-xs text-zinc-500">
                        {event.actorName || event.actorUsername || "系统"} · {event.createdAt ? formatDateTime(event.createdAt) : "—"}
                      </p>
                      {event.note && <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-zinc-600">{event.note}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </QuoteDialogContent>
          </Dialog>
        </div>

        {(() => {
          const canRunPrimary = canEdit || (primary === "approved" && canApprove);
          const canReturn = status === "pending_approval" && canApprove;
          const canRunAlternatives = canEdit && !canReturn && alternatives.length > 0;
          if (!canRunPrimary && !canRunAlternatives && !canReturn) return null;
          return (
            <div className="flex flex-wrap items-center gap-2">
              {primary && canRunPrimary && (
                <Button data-status-target={primary} size="sm" className="h-8 text-xs" disabled={isPending} onClick={event => prepare(primary, event.currentTarget)}>
                  <ArrowRight className="size-3.5" aria-hidden />{ACTION_LABEL[primary]}
                </Button>
              )}
              {canReturn && (
                <Button variant="outline" size="sm" className="h-8 text-xs" disabled={isPending} onClick={event => prepare("draft", event.currentTarget)}>退回修改</Button>
              )}
              {canRunAlternatives && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button ref={menuTrigger} variant="outline" size="sm" className="h-8 text-xs" disabled={isPending}>
                      其他状态<ChevronDown className="size-3.5" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-32" onCloseAutoFocus={event => {
                    if (openingFromMenu.current) {
                      event.preventDefault();
                      openingFromMenu.current = false;
                    }
                  }}>
                    {alternatives.map(next => (
                      <DropdownMenuItem key={next} data-status-target={next} onSelect={() => {
                        openingFromMenu.current = true;
                        prepare(next, menuTrigger.current);
                      }}>
                        {status === "pending_approval" && next === "draft" ? "撤回审批" : ACTION_LABEL[next]}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          );
        })()}
      </div>

      {(stale || gateHint) && (
        <div className="space-y-1 border-t border-zinc-100 px-4 py-2 text-xs leading-5 text-zinc-600 sm:px-5">
          {gateHint && <p role="status">{gateHint}</p>}
          {stale && <p role="status" className="flex items-center gap-1.5"><AlertCircle className="size-3.5 shrink-0" aria-hidden />{stale.message}</p>}
        </div>
      )}

      <Dialog open={action !== null} onOpenChange={open => { if (!open && !isPending) setAction(null); }}>
        {action && (
          <QuoteDialogContent
            className="sm:max-w-md"
            showCloseButton={!isPending}
            onEscapeKeyDown={event => { if (isPending) event.preventDefault(); }}
            onInteractOutside={event => { if (isPending) event.preventDefault(); }}
            onCloseAutoFocus={event => {
              if (actionTrigger.current?.isConnected) {
                event.preventDefault();
                actionTrigger.current.focus();
              }
            }}
          >
            <QuoteDialogHeader icon={Icon} title={actionLabel} description={actionHint} />
            {checkingBeforeSend && (
              <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-xs leading-5 text-zinc-700">
                <p className="font-medium">发送前还有 {pendingFindings.length} 项待补</p>
                <ul className="max-h-32 list-disc space-y-1 overflow-y-auto pl-4">
                  {pendingFindings.map(finding => <li key={finding.message}>{finding.message}</li>)}
                </ul>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1 size-4 shrink-0 accent-red-600" checked={acknowledged} disabled={isPending}
                    onChange={event => setAcknowledgedFindings(event.target.checked ? checkVersion : null)} />
                  <span>我已核对这些待补项，确认可以推进</span>
                </label>
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor={`quote-status-note-${quoteId}`} className="text-xs font-medium text-zinc-700">{noteLabel}</label>
              <Textarea id={`quote-status-note-${quoteId}`} value={note} disabled={isPending} onChange={event => setNote(event.target.value)} maxLength={500} rows={3} className="min-h-20 resize-y text-sm" />
              {(versionChanged || error) && <p role="alert" className="text-xs leading-5 text-red-700">{versionChanged ? "报价版本已更新，请关闭后重新核对再操作。" : error}</p>}
            </div>
            <QuoteDialogFooter>
              <Button variant="outline" disabled={isPending} onClick={() => setAction(null)}>取消</Button>
              <Button disabled={!canSubmit || (returning && !note.trim())} onClick={() => {
                if (canSubmit && (!returning || note.trim())) onChange({ status: action.target, note: note.trim() || undefined, ...(returning ? { returnApproval: true } : {}) });
              }}>
                {isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
                确认更新
              </Button>
            </QuoteDialogFooter>
          </QuoteDialogContent>
        )}
      </Dialog>
    </section>
  );
}
