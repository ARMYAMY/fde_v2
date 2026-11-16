import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2, MessageSquare, Send, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DEFAULT_TAX_CONFIG, type BuilderItem, type BuilderRole, type BuilderTaxConfig, type CopilotAction } from "@contracts/builder";
import { stableStringify } from "@contracts/quote";
import { previewCopilotActions, type CopilotPreview, type CopilotSnapshot } from "@/lib/quoteCopilotDiff";
import { formatCents } from "@/lib/quote";
import { cn } from "@/lib/utils";

type ChatMessage = { role: "user" | "assistant"; text: string; preview?: CopilotPreview; warnings?: string[] };
type RequestContext = { basis: string; revision: number; instruction: string };
type Proposal = RequestContext & { preview: CopilotPreview; warnings: string[] };
type ActiveRequest = RequestContext & { controller: AbortController };

type Props = {
  open: boolean;
  onClose: () => void;
  items: BuilderItem[];
  roles: BuilderRole[];
  discountPct: number;
  taxConfig?: BuilderTaxConfig;
  disabled?: boolean;
  /** 父级将整组 actions 一次压入撤销栈。 */
  onApply: (actions: CopilotAction[]) => void;
};

const QUICK_CMDS = [
  "打 9 折",
  "把第一条改成 10 人天",
  "驻场改成 2 人 3 个月",
  "增加一个 5 人天的安全加固模块",
];
const STALE_MESSAGE = "报价明细或计价设置已变化，本次 AI 结果已作废，没有覆盖当前内容。请重新发送修改要求。";
const CANCEL_MESSAGE = "已取消本次修改，报价保持不变。可以调整输入后重新发送。";
const DISABLED_MESSAGE = "当前报价暂时无法编辑，本次修改未应用。请稍后重新发送。";

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/fetch|network|json|unexpected|connection|timeout|timed out/i.test(message)) {
    return "连接中断或等待超时，报价未修改。输入已保留，可以直接重试。";
  }
  return `未能修改报价：${message || "AI 暂时无法处理，请稍后重试。"} 输入已保留，可以重试。`;
}

function ChangePreview({ preview }: { preview: CopilotPreview }) {
  return (
    <div className="mt-2.5 space-y-3">
      <dl className="space-y-2.5">
        {preview.changes.map(change => (
          <div key={change.key} className="space-y-1">
            <dt className="font-medium text-zinc-800">{change.label}</dt>
            <dd className="space-y-1 break-words text-zinc-600">
              <p><span className="text-zinc-500">修改前：</span>{change.before}</p>
              <p><span className="text-zinc-500">修改后：</span>{change.after}</p>
            </dd>
          </div>
        ))}
      </dl>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-zinc-100/80 p-2.5 tabular-nums">
        <div><dt className="text-zinc-500">修改前含税总价</dt><dd className="mt-1 font-semibold text-zinc-800">{formatCents(preview.beforeTotalCents)}</dd></div>
        <div><dt className="text-zinc-500">修改后含税总价</dt><dd className="mt-1 font-semibold text-zinc-900">{formatCents(preview.afterTotalCents)}</dd></div>
      </dl>
    </div>
  );
}

function Warnings({ warnings }: { warnings?: string[] }) {
  return warnings?.length ? (
    <ul className="mt-2 space-y-1 text-zinc-700" aria-label="修改提示">
      {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
    </ul>
  ) : null;
}

/** 稳定挂载保存会话；每次请求与确认都绑定发出时的整份报价基线。 */
export function BuilderCopilot({ open, onClose, items, roles, discountPct, taxConfig = DEFAULT_TAX_CONFIG, disabled = false, onApply }: Props) {
  const utils = trpc.useUtils();
  const [log, setLog] = useState<ChatMessage[]>([
    { role: "assistant", text: "告诉我需要修改的内容。明确的人天和说明修改会直接应用；折扣、税目、对外价格或范围等重要修改会先展示实际变更。应用后可在报价明细处撤销。" },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const activeRequest = useRef<ActiveRequest | null>(null);
  const proposalRef = useRef<Proposal | null>(null);
  const mounted = useRef(false);
  const revision = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const basis = stableStringify({ items, roles, discountPct, taxConfig });
  const latest = useRef({ open, disabled, basis, onApply });

  const cancel = useCallback((message: string) => {
    const request = activeRequest.current;
    const pending = proposalRef.current;
    activeRequest.current = null;
    proposalRef.current = null;
    request?.controller.abort();
    if (!request && !pending) return;
    setBusy(false);
    setProposal(null);
    setLog(current => [...current, { role: "assistant", text: message }]);
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const request = activeRequest.current;
      activeRequest.current = null;
      proposalRef.current = null;
      request?.controller.abort();
    };
  }, []);

  useLayoutEffect(() => {
    // 记录曾经变化，即使用户随后撤销回原值，也拒绝旧请求。
    if (latest.current.basis !== basis) revision.current += 1;
    latest.current = { open, disabled, basis, onApply };
    if (!open || disabled) {
      cancel(disabled ? DISABLED_MESSAGE : CANCEL_MESSAGE);
    } else if (proposalRef.current && proposalRef.current.revision !== revision.current) {
      cancel(STALE_MESSAGE);
    }
  }, [basis, open, disabled, onApply, cancel]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [log, proposal, busy, open]);

  function isCurrent(context: RequestContext): boolean {
    return mounted.current && latest.current.open && !latest.current.disabled
      && context.basis === latest.current.basis && context.revision === revision.current;
  }

  function apply(change: Proposal) {
    if (!isCurrent(change)) {
      proposalRef.current = null;
      setProposal(null);
      setLog(current => [...current, { role: "assistant", text: latest.current.disabled ? DISABLED_MESSAGE : STALE_MESSAGE }]);
      return;
    }
    // 先消费确认，防止连续点击把同一组 actions 重复加入撤销栈。
    proposalRef.current = null;
    setProposal(null);
    try {
      latest.current.onApply(change.preview.actions);
      setInput(current => current === change.instruction ? "" : current);
      setLog(current => [...current, {
        role: "assistant", text: "已应用修改，可在报价明细处撤销。", preview: change.preview, warnings: change.warnings,
      }]);
    } catch (error) {
      setLog(current => [...current, { role: "assistant", text: errorMessage(error) }]);
    }
  }

  async function send(text: string) {
    const instruction = text.trim();
    if (!instruction || instruction.length > 1000 || !open || disabled || activeRequest.current || proposalRef.current) return;
    const snapshot: CopilotSnapshot = {
      items: items.map(item => ({ ...item })), roles: roles.map(role => ({ ...role })),
      discountPct, taxConfig: { ...taxConfig },
    };
    const request: ActiveRequest = { instruction, basis, revision: revision.current, controller: new AbortController() };
    activeRequest.current = request;
    setBusy(true);
    setInput(instruction);
    setLog(current => [...current, { role: "user", text: instruction }]);
    try {
      const requestInput = { instruction, ...snapshot };
      const result = await utils.client.quote.copilotParse.mutate(requestInput, { signal: request.controller.signal });
      if (!mounted.current || activeRequest.current !== request || request.controller.signal.aborted) return;
      if (!isCurrent(request)) {
        setLog(current => [...current, { role: "assistant", text: latest.current.disabled ? DISABLED_MESSAGE : STALE_MESSAGE }]);
        return;
      }
      const preview = previewCopilotActions(snapshot, result.actions);
      if (!preview.changes.length) {
        setLog(current => [...current, {
          role: "assistant", text: `${result.reply || "这次没有实际变更。"} 报价保持不变。`, warnings: result.warnings,
        }]);
        return;
      }
      const change: Proposal = { ...request, preview, warnings: result.warnings };
      // 服务端 economic 也包含普通工作量；确认以实际净变更的高影响字段为准。
      if (preview.requiresConfirmation) {
        proposalRef.current = change;
        setProposal(change);
      } else {
        apply(change);
      }
    } catch (error) {
      if (mounted.current && activeRequest.current === request && !request.controller.signal.aborted) {
        setLog(current => [...current, { role: "assistant", text: errorMessage(error) }]);
      }
    } finally {
      if (mounted.current && activeRequest.current === request) {
        activeRequest.current = null;
        setBusy(false);
      }
    }
  }

  function close() {
    cancel(CANCEL_MESSAGE);
    onClose();
  }

  const inputDisabled = disabled || busy || proposal !== null;
  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen) close(); }}>
      <DialogContent
        showCloseButton={false}
        className="bottom-4 left-auto right-4 top-auto flex h-[75dvh] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl border-zinc-200 bg-white p-0 shadow-2xl sm:bottom-6 sm:right-6 sm:max-w-md print:hidden"
        onOpenAutoFocus={event => {
          returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          if (!inputDisabled) { event.preventDefault(); inputRef.current?.focus(); }
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
        }}
      >
        <header className="flex shrink-0 items-start justify-between gap-3 bg-red-600 px-4 py-3 text-white">
          <div>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <span className="rounded bg-white/20 px-1.5 py-0.5 text-[11px] font-bold">AI</span>
              AI 改单助手
            </DialogTitle>
            <DialogDescription className="mt-1.5 text-xs leading-5 text-white/85">描述你想怎么改，应用后可在报价明细处撤销。</DialogDescription>
          </div>
          <DialogClose asChild>
            <button type="button" className="rounded p-1 text-white/80 hover:text-white focus-visible:outline focus-visible:outline-2" aria-label="关闭对话">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </DialogClose>
        </header>

        <div role="log" aria-label="改单对话记录" aria-live="polite" aria-relevant="additions text" className="min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-zinc-50 p-3.5 text-xs leading-relaxed">
          {log.map((message, index) => (
            <div
              key={index}
              className={cn(
                "max-w-[92%] whitespace-pre-wrap break-words rounded-xl border p-2.5",
                message.role === "assistant" ? "border-zinc-200 bg-white text-zinc-700" : "ml-auto border-red-200 bg-red-50 text-red-800"
              )}
            >
              <p>{message.text}</p>
              {message.preview && <ChangePreview preview={message.preview} />}
              <Warnings warnings={message.warnings} />
            </div>
          ))}
          {proposal && (
            <section aria-label="待确认的报价修改" className="rounded-xl border border-zinc-200/80 bg-white p-3">
              <h3 className="text-sm font-semibold text-zinc-900">确认本次修改</h3>
              <p className="mt-1 text-zinc-500">核对实际变更和总价后，一次应用全部修改。</p>
              <ChangePreview preview={proposal.preview} />
              <Warnings warnings={proposal.warnings} />
              <div className="mt-3 flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => cancel(CANCEL_MESSAGE)}>取消修改</Button>
                <Button type="button" size="sm" disabled={disabled} onClick={() => { if (proposalRef.current) apply(proposalRef.current); }}>确认应用</Button>
              </div>
            </section>
          )}
          {busy && <p role="status" className="flex items-center gap-2 px-1 text-zinc-500"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />正在理解修改要求…</p>}
          <div ref={endRef} />
        </div>

        {disabled && <p role="status" className="shrink-0 border-t border-zinc-100 px-3 py-2 text-xs text-zinc-500">当前报价正在处理，请稍后修改。</p>}
        <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-zinc-100 bg-white px-3 py-2">
          {QUICK_CMDS.map(command => (
            <button
              key={command}
              type="button"
              onClick={() => void send(command)}
              disabled={inputDisabled}
              className="rounded-full bg-zinc-100 px-2 py-1 text-[11px] text-zinc-700 hover:bg-zinc-200 disabled:opacity-50"
            >{command}</button>
          ))}
        </div>
        <form
          className="flex shrink-0 items-center gap-2 border-t border-zinc-200 bg-white p-2.5"
          onSubmit={event => { event.preventDefault(); void send(input); }}
        >
          <Input
            ref={inputRef}
            aria-label="修改要求"
            value={input}
            onChange={event => setInput(event.target.value)}
            placeholder="例如：打 9 折、第一项改成 10 人天…"
            maxLength={1000}
            disabled={inputDisabled}
            className="min-w-0 flex-1"
          />
          {busy ? (
            <Button type="button" size="sm" variant="outline" onClick={() => cancel(CANCEL_MESSAGE)}>取消请求</Button>
          ) : (
            <Button type="submit" size="sm" aria-label="发送修改要求" disabled={inputDisabled || !input.trim()}><Send className="h-4 w-4" aria-hidden="true" /></Button>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CopilotTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="fixed bottom-6 right-6 z-40 flex items-center gap-2 rounded-full bg-red-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg transition-transform hover:bg-red-700 active:scale-95 print:hidden"
    >
      <span className="rounded bg-white/20 px-1.5 py-0.5 text-xs font-bold">AI</span>
      <MessageSquare className="h-4 w-4" aria-hidden="true" />
      AI 助手
    </button>
  );
}
