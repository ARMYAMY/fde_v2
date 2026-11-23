import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, BookOpen, ChevronDown, ExternalLink, Library, ReceiptText, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { useQuoteInputDraft } from "@/hooks/useQuoteInputDraft";
import { QuoteAiTaskStatus } from "./QuoteAiTaskStatus";
import { FdeAssistantMark, FdeSendGlyph, FdeStopGlyph } from "./FdeAssistantArtwork";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  BuilderItemsSchema,
  BuilderTaxConfigSchema,
  DEFAULT_TAX_CONFIG,
  type BuilderItem,
  type BuilderRole,
  type BuilderTaxConfig,
  type CopilotAction,
  type FdeAssistantContext,
  type FdeAssistantStage,
} from "@contracts/builder";
import { stableStringify } from "@contracts/quote";
import { previewCopilotActions, type CopilotPreview, type CopilotSnapshot } from "@/lib/quoteCopilotDiff";
import { formatCents } from "@/lib/quote";

type MessageMemory = { id: number; quoteId: number; quoteNo: string; title: string; content: string };
type MessageReferences = { priceBookVersion: number | null; itemCount: number | null; memories: MessageMemory[] };
type ChatMessage = { role: "user" | "assistant"; text: string; preview?: CopilotPreview; warnings?: string[]; references?: MessageReferences; undoToken?: string };
type RequestContext = { basis: string; revision: number; instruction: string; requestId?: string };
type Proposal = RequestContext & { preview: CopilotPreview; warnings: string[] };
type ActiveRequest = RequestContext & { controller: AbortController };

type Props = {
  open: boolean;
  onClose: () => void;
  /** builder=新建工作台；revise=修改报价弹窗；detail=详情页只读答疑（不出改单提案）。 */
  stage?: FdeAssistantStage;
  /** 详情页等只读场景的 grounded 数字：后端只允许引用这些作答。 */
  context?: FdeAssistantContext;
  /** 同一页面存在多份草稿/多个报价时隔离助手任务、已消费标记和未发送输入。 */
  assistantScope?: string;
  items?: BuilderItem[];
  roles?: BuilderRole[];
  discountPct?: number;
  taxConfig?: BuilderTaxConfig;
  /** 当前价目表版本：用于回答引用标注。 */
  priceBookVersion?: number | null;
  /** 来源报价：用于审计上下文与引用。 */
  quoteId?: number;
  disabled?: boolean;
  /** 父级将整组 actions 一次压入撤销栈（detail 阶段不会触发）。 */
  onApply?: (actions: CopilotAction[]) => void;
  /** detail 阶段识别到改单意图时，把原话交给父级打开修订窗口。 */
  onEditHandoff?: (instruction: string) => void;
  reviewSummary?: ReactNode;
  /** 修订窗口打开时的待执行指令（一次性：自动发送后回调消费）。 */
  handoffInstruction?: string | null;
  onHandoffConsumed?: () => void;
  /** 撤销最近一次由助手应用的修改（仅编辑阶段；token 校验后才可点）。 */
  onUndo?: () => boolean;
};

const QUICK_CMDS: Record<FdeAssistantStage, string[]> = {
  builder: ["打 9 折", "把第一条改成 10 人天", "驻场改成 2 人 3 个月", "现在毛利多少、过红线了吗", "怎么报更稳妥"],
  revise: ["打 9 折", "把第一条改成 10 人天", "这版和上一版差多少", "毛利和红线怎么样", "帮我检查有没有风险"],
  detail: ["这单毛利和红线怎么样", "总价构成是什么", "下一步该做什么", "帮我检查这单有没有风险", "客户确认单和合同怎么出"],
};
const WELCOME: Record<FdeAssistantStage, string> = {
  builder: "可以直接说改单，比如「打 9 折」「某项改 10 人天」；也可以问毛利、红线、怎么报更稳妥。",
  revise: "可以直接说这版怎么改；也可以问当前毛利、红线，以及和上一版的差异。",
  detail: "可以问这单的价、毛利、红线、版本差异和下一步；要改价，我会直接帮你打开修订窗口。",
};
const STALE_MESSAGE = "报价明细或计价设置已变化，本次 AI 结果已作废，没有覆盖当前内容。请重新发送修改要求。";
const CANCEL_MESSAGE = "已取消本次修改，报价保持不变。可以调整输入后重新发送。";
const DISABLED_MESSAGE = "当前报价暂时无法编辑，本次修改未应用。请稍后重新发送。";

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/输入或版本已变化/.test(message)) return STALE_MESSAGE;
  if (/fetch|network|json|unexpected|connection|timeout|timed out/i.test(message)) {
    return "连接中断或等待超时，报价未修改。输入已保留，可以直接重试。";
  }
  return `未能处理：${message || "AI 暂时无法处理，请稍后重试。"} 输入已保留，可以重试。`;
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
    <div className="mt-2 rounded-lg border border-amber-100 bg-amber-50/70 px-2.5 py-2" aria-label="核对提示">
      <p className="flex items-center gap-1 text-[10px] font-medium text-amber-800">
        <AlertTriangle className="size-3" aria-hidden />核对提示
      </p>
      <ul className="mt-1 space-y-0.5 text-[10.5px] leading-4 text-amber-900">
        {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
      </ul>
    </div>
  ) : null;
}

function Citations({ references }: { references: MessageReferences }) {
  const [open, setOpen] = useState<"sources" | "memories" | null>(null);
  const { priceBookVersion, itemCount, memories } = references;
  const hasPriceBook = priceBookVersion != null;
  const toggle = (panel: "sources" | "memories") => setOpen(current => current === panel ? null : panel);
  return (
    <div className="mt-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {hasPriceBook ? (
          <button type="button" onClick={() => toggle("sources")} aria-expanded={open === "sources"}
            className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600 transition-colors hover:bg-zinc-200">
            <BookOpen className="size-2.5" aria-hidden />知识库 · 价目表 v{priceBookVersion}
            <ChevronDown className={"size-2.5 transition-transform " + (open === "sources" ? "rotate-180" : "")} aria-hidden />
          </button>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600">
            <BookOpen className="size-2.5" aria-hidden />知识库 · 价目表
          </span>
        )}
        {itemCount != null && (
          <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600">
            <ReceiptText className="size-2.5" aria-hidden />当前明细 {itemCount} 项
          </span>
        )}
        {memories.length > 0 ? (
          <button type="button" onClick={() => toggle("memories")} aria-expanded={open === "memories"}
            className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600 transition-colors hover:bg-zinc-200">
            <Library className="size-2.5" aria-hidden />团队记忆 {memories.length} 条
            <ChevronDown className={"size-2.5 transition-transform " + (open === "memories" ? "rotate-180" : "")} aria-hidden />
          </button>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100/70 px-2 py-0.5 text-[10px] text-zinc-400" title="本次回答未命中团队记忆">
            <Library className="size-2.5" aria-hidden />团队记忆 0 条 · 未命中
          </span>
        )}
      </div>
      {open === "sources" && hasPriceBook && (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 px-2.5 py-2" aria-label="价目表引用">
          <p className="text-[10.5px] leading-4 text-zinc-600">
            回答中的金额、税率与红线按价目表 v{priceBookVersion} 计算{itemCount != null ? `，当前明细 ${itemCount} 项` : ""}。
          </p>
          <a href="#/quotes/price-book" target="_blank" rel="noopener noreferrer"
            className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-red-600 underline-offset-2 hover:text-red-700 hover:underline">
            打开价目表 <ExternalLink className="size-2.5" aria-hidden />
          </a>
        </div>
      )}
      {open === "memories" && memories.length > 0 && (
        <ul className="space-y-1.5 rounded-lg border border-zinc-200 bg-zinc-50/70 px-2.5 py-2" aria-label="引用的团队记忆">
          {memories.map(memory => (
            <li key={memory.id} className="text-[10.5px] leading-4 text-zinc-600">
              <a href={`#/quotes/${memory.quoteId}`} target="_blank" rel="noopener noreferrer"
                className="font-mono text-[9.5px] text-zinc-500 underline-offset-2 hover:text-red-600 hover:underline">
                {memory.quoteNo}
              </a>
              <span className="mx-1 text-zinc-300">·</span>
              <span>{memory.content}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function IntroPanel({ stage, priceBookVersion, itemCount, onAsk, disabled }: {
  stage: FdeAssistantStage;
  priceBookVersion?: number | null;
  itemCount: number | null;
  onAsk: (question: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="contract-stagger space-y-5 p-5">
      <div className="space-y-3">
        <p className="text-sm font-medium text-zinc-900">{stage === "detail" ? "这份报价，想了解什么？" : "这份报价，想怎么调整？"}</p>
        <p className="text-xs leading-6 text-zinc-500">{WELCOME[stage]}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400">
          <span className="inline-flex items-center gap-1"><BookOpen className="size-3" aria-hidden />价目表{priceBookVersion ? " v" + priceBookVersion : ""}</span>
          {itemCount != null && <span className="inline-flex items-center gap-1"><ReceiptText className="size-3" aria-hidden />{itemCount} 项明细</span>}
          <span className="inline-flex items-center gap-1"><Library className="size-3" aria-hidden />团队经验</span>
        </p>
      </div>
      <div className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200">
        {QUICK_CMDS[stage].slice(0, 3).map(question => (
          <button key={question} type="button" onClick={() => onAsk(question)} disabled={disabled}
            className="group flex w-full items-center gap-3 bg-white px-3.5 py-3 text-left text-xs leading-5 text-zinc-600 transition-colors hover:bg-zinc-50 disabled:opacity-50 motion-reduce:transition-none">
            <span className="min-w-0 flex-1">{question}</span>
            <ArrowRight className="size-3.5 shrink-0 text-zinc-300 group-hover:text-red-600" aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
}

/** 稳定挂载保存会话；编辑阶段每次请求与确认都绑定发出时的整份报价基线；detail 阶段只答疑、不产出可应用动作。 */
export function BuilderCopilot({
  open,
  onClose,
  stage = "builder",
  context,
  assistantScope,
  items = [],
  roles = [],
  discountPct = 100,
  taxConfig = DEFAULT_TAX_CONFIG,
  priceBookVersion,
  quoteId,
  disabled = false,
  onApply,
  onEditHandoff,
  reviewSummary,
  handoffInstruction,
  onHandoffConsumed,
  onUndo,
}: Props) {
  const consultOnly = stage === "detail";
  const scopeKey = `${stage}:${assistantScope ?? "main"}`;
  const [log, setLog] = useState<ChatMessage[]>([]);
  const [input, setInput] = useQuoteInputDraft(`copilot-instruction:${scopeKey}`, "");
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  /** 最近一次由助手应用、可撤销的修改 token：撤销或外部再修改后失效。 */
  const [undoToken, setUndoToken] = useState<string | null>(null);
  const undoTokenRef = useRef<string | null>(null);
  /** token 签发时的 revision：外部再修改会使 revision 前进，超过该值即作废撤销入口。 */
  const undoAppliedRevision = useRef(0);
  const activeRequest = useRef<ActiveRequest | null>(null);
  const proposalRef = useRef<Proposal | null>(null);
  /** 已应用/已展示的持久任务：关闭重开或刷新页面不再把同一结果恢复成待确认提案。 */
  const consumedTaskId = useRef<string | null>(null);
  const consumedKey = `fde:copilot-consumed:${scopeKey}`;
  const mounted = useRef(false);
  const logRef = useRef<ChatMessage[]>([]);
  const revision = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const basis = stableStringify({ items, roles, discountPct, taxConfig });
  const utils = trpc.useUtils();
  const collectReferences = useCallback(async (instruction: string): Promise<MessageReferences> => {
    let memories: MessageMemory[] = [];
    try {
      const rows = await utils.client.quoteMemory.search.query({ query: instruction.slice(0, 120), limit: 3 });
      memories = (rows ?? []).slice(0, 3).map(row => ({
        id: row.id,
        quoteId: row.quoteId,
        quoteNo: row.quoteNo,
        title: row.quoteTitle,
        content: row.content.length > 80 ? row.content.slice(0, 80) + "…" : row.content,
      }));
    } catch { /* 记忆检索失败不影响回答 */ }
    return {
      priceBookVersion: priceBookVersion ?? null,
      itemCount: consultOnly ? null : items.length,
      memories,
    };
  }, [consultOnly, items.length, priceBookVersion, utils]);
  const latest = useRef({ open, disabled, basis, consultOnly, onApply, onEditHandoff, onUndo });
  const copilot = useQuoteAiTask("copilot", {
    // 场景 + 草稿/报价隔离：避免同一 URL hash 下把另一份内容的 AI 任务当成「恢复任务」。
    scope: scopeKey,
    enabled: open && !disabled,
    accept: saved => stableStringify({ items: saved.items, roles: saved.roles, discountPct: saved.discountPct, taxConfig: saved.taxConfig }) === latest.current.basis,
    onTaskId: requestId => { consumedTaskId.current = requestId; },
    onSuccess: async (result, saved, restored) => {
      if (restored) {
        let seen = "";
        try { seen = sessionStorage.getItem(consumedKey) ?? ""; } catch { /* 存储不可用不影响会话 */ }
        if (seen && seen === consumedTaskId.current) return;
      }
      if (!restored || !latest.current.open || latest.current.disabled) return;
      if (latest.current.consultOnly || result.intent === "consult") {
        // 只读答疑：恢复的是一次回答，不生成任何可应用提案；答复已完成，输入框不再留着已发送的问题。
        const references = await collectReferences(saved.instruction);
        setLog([{ role: "user", text: saved.instruction }, { role: "assistant", text: result.reply || "已恢复上次应答。", warnings: result.warnings, references }]);
        clearSent(saved.instruction);
        if (consumedTaskId.current) { try { sessionStorage.setItem(consumedKey, consumedTaskId.current); } catch { /* ignore */ } }
        return;
      }
      const preview = previewCopilotActions(
        {
          items: BuilderItemsSchema.parse(saved.items ?? []),
          roles: saved.roles ?? [],
          discountPct: saved.discountPct ?? 100,
          taxConfig: BuilderTaxConfigSchema.parse(saved.taxConfig ?? DEFAULT_TAX_CONFIG),
        },
        result.actions,
      );
      const references = await collectReferences(saved.instruction);
      setLog([{ role: "user", text: saved.instruction }, { role: "assistant", text: "已恢复上次 AI 方案，尚未修改报价，请核对后确认。", warnings: result.warnings, references }]);
      if (preview.changes.length) {
        // 待确认提案保留原指令，取消或作废后可直接改词重试。
        setInput(saved.instruction);
        const proposal = { instruction: saved.instruction, basis: latest.current.basis, revision: revision.current, preview, warnings: result.warnings };
        proposalRef.current = proposal; setProposal(proposal);
      } else {
        clearSent(saved.instruction);
      }
    },
    onError: (error, task) => {
      // 状态条已从助手弹窗移除：恢复/后台任务失败把原因留在对话里；当前发送仍由 send() 的 catch 统一提示，避免重复。
      if (!mounted.current || !latest.current.open || activeRequest.current) return;
      // 全新会话里恢复到的旧任务没有上下文（用户还没看到过任何 AI 结果），静默丢弃：
      // - 属于另一份报价输入的失败/旧结果；- 超过 5 分钟才失败/中断的残留任务（例如上次服务重启留下的孤儿任务）。
      // 同会话（如收起重开）或本会话的新失败仍要提示，否则用户会以为结果丢了。
      if (!logRef.current.length) {
        const ageMs = task?.createdAt ? Date.now() - task.createdAt : Infinity;
        if ((error as Error & { taskMismatch?: boolean }).taskMismatch || ageMs > 5 * 60_000 || /输入或版本已变化/.test(error.message)) return;
      }
      setLog(current => [...current, { role: "assistant", text: errorMessage(error) }]);
    },
  });

  const isGenerating = busy || copilot.isPending;

  const cancel = useCallback((message: string, options: { abort?: boolean; silent?: boolean } = {}) => {
    const request = activeRequest.current;
    const pending = proposalRef.current;
    activeRequest.current = null;
    proposalRef.current = null;
    // 关闭/禁用只停止查看，不终止已提交的后台任务；只有用户明确点“取消”才 abort。
    if (options.abort !== false) request?.controller.abort();
    if (!request && !pending) return;
    setBusy(false);
    setProposal(null);
    // silent：收起/禁用等非用户决策不往对话里追加消息，避免重开时像一句模型发言。
    if (!options.silent) setLog(current => [...current, { role: "assistant", text: message }]);
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeRequest.current = null;
      proposalRef.current = null;
      // 卸载不 abort：后台 AI 任务由 useQuoteAiTask 托管，迟到结果不会应用到已卸载页面。
    };
  }, []);

  // 等待计时：以任务创建时间为准（含恢复任务），本地每秒重算；isGenerating=false 时暂停。
  const [nowMs, setNowMs] = useState(() => Date.now());
  const waitStartedAt = copilot.startedAt ?? (copilot.isPending ? nowMs : null);
  const waitedSeconds = waitStartedAt != null ? Math.max(0, Math.floor((nowMs - waitStartedAt) / 1000)) : 0;
  useEffect(() => {
    if (!copilot.isPending) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [copilot.isPending]);

  useLayoutEffect(() => {
    // 记录曾经变化，即使用户随后撤销回原值，也拒绝旧请求。
    // 基线变化时不能立即清撤销 token：助手自己应用修改也会触发 basis 变化（那正是要撤销的改动）。
    // token 由 apply() 每次重新签发；只有 revision 落后于当前（外部又改过）才作废入口。
    if (latest.current.basis !== basis) revision.current += 1;
    latest.current = { open, disabled, basis, consultOnly, onApply, onEditHandoff, onUndo };
    if (undoTokenRef.current && undoAppliedRevision.current < revision.current) {
      undoTokenRef.current = null;
      setUndoToken(null);
    }
    if (!open || disabled) {
      cancel(disabled ? DISABLED_MESSAGE : CANCEL_MESSAGE, { abort: false, silent: true });
    } else if (proposalRef.current && proposalRef.current.revision !== revision.current) {
      cancel(STALE_MESSAGE);
    }
  }, [basis, open, disabled, consultOnly, onApply, onEditHandoff, onUndo, cancel]);

  useLayoutEffect(() => { logRef.current = log; }, [log]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [log, proposal, busy, open]);

  // 等待气泡出现（含刷新/收起重开恢复出的任务）时滚到可见处；只在生成状态切换时滚一次，不随秒表每秒钟打断阅读。
  useEffect(() => {
    if (open && isGenerating) endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [isGenerating, open]);

  // 修订窗口的联动入口：把详情页助手带过来的要求预填并自动执行一次（一次性消费，防重复）。
  const handoffRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !handoffInstruction) return;
    if (handoffRef.current === handoffInstruction) return;
    handoffRef.current = handoffInstruction;
    setInput(handoffInstruction);
    let fired = false;
    const timer = window.setTimeout(() => {
      fired = true;
      if (!mounted.current) return;
      // 先发送再消费：消费会改变 prop，若提前消费会触发本 effect 清理从而取消这次发送。
      void send(handoffInstruction);
      onHandoffConsumed?.();
    }, 80);
    return () => {
      window.clearTimeout(timer);
      // StrictMode / HMR 会立即 cleanup 再重新 setup：未真正发送时重置标记，让下一次 setup 能重新调度。
      if (!fired) handoffRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, handoffInstruction]);

  function isCurrent(context: RequestContext): boolean {
    return mounted.current && latest.current.open && !latest.current.disabled
      && context.basis === latest.current.basis && context.revision === revision.current;
  }

  /** 答复已完成：清掉仍是本次发送内容的输入框；失败、中断或待确认提案时保留，便于直接重试。 */
  function clearSent(instruction: string) {
    setInput(current => current === instruction ? "" : current);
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
    const appliedTaskId = change.requestId ?? consumedTaskId.current;
    if (appliedTaskId) {
      consumedTaskId.current = appliedTaskId;
      try { sessionStorage.setItem(consumedKey, appliedTaskId); } catch { /* 存储不可用不影响本次应用 */ }
    }
    try {
      latest.current.onApply?.(change.preview.actions);
      clearSent(change.instruction);
      // 撤销入口只对最近一次助手应用有效：token 随消息存档；revision 记录签发点，外部再修改后作废。
      const token = `copilot-apply:${change.instruction}:${Date.now()}`;
      undoTokenRef.current = token;
      undoAppliedRevision.current = revision.current + 1;
      setUndoToken(token);
      setLog(current => [...current, {
        role: "assistant", text: "已应用修改，可在报价明细处撤销。", preview: change.preview, warnings: change.warnings, undoToken: token,
      }]);
    } catch (error) {
      setLog(current => [...current, { role: "assistant", text: errorMessage(error) }]);
    }
  }

  function undoLastApply(message: ChatMessage) {
    // token 校验：只撤销最近一次助手应用的修改；已撤销（消息内）或基线变化后入口失效。
    if (!message.undoToken || !onUndo || message.undoToken !== undoTokenRef.current) return;
    const undone = onUndo();
    if (undone) {
      undoTokenRef.current = null;
      setUndoToken(null);
      setLog(current => current.map(entry => entry.undoToken === message.undoToken ? { ...entry, undoToken: undefined } : entry));
    }
  }

  async function send(text: string) {
    const instruction = text.trim();
    if (!instruction || instruction.length > 1000 || !open || disabled || copilot.isPending || activeRequest.current || proposalRef.current) return;
    const snapshot: CopilotSnapshot = {
      items: items.map(item => ({ ...item })), roles: roles.map(role => ({ ...role })),
      discountPct, taxConfig: { ...taxConfig },
    };
    const request: ActiveRequest = { instruction, basis, revision: revision.current, controller: new AbortController() };
    activeRequest.current = request;
    setBusy(true);
    setInput(instruction);
    setLog(current => [...current, { role: "user", text: instruction }]);
    const refsPromise = collectReferences(instruction);
    try {
      const requestInput = consultOnly
        ? { instruction, stage, context, items: [], roles: [], discountPct: 100, taxConfig }
        : { instruction, stage, context, ...snapshot };
      if (quoteId) (requestInput as { quoteId?: number }).quoteId = quoteId;
      const result = await copilot.mutateAsync(requestInput, { signal: request.controller.signal });
      const references = await refsPromise;
      if (!mounted.current || activeRequest.current !== request || request.controller.signal.aborted) return;
      if (!isCurrent(request)) {
        setLog(current => [...current, { role: "assistant", text: latest.current.disabled ? DISABLED_MESSAGE : STALE_MESSAGE }]);
        return;
      }
      // 详情页只读：改单意图交给父级打开修订窗口，其余问题按答疑展示
      if (consultOnly) {
        if (result.intent === "edit") {
          latest.current.onEditHandoff?.(instruction);
          setLog(current => [...current, {
            role: "assistant",
            text: result.reply || "这条修改要在修订窗口里应用，正在为你打开修订窗口…",
            warnings: result.warnings, references,
          }]);
          clearSent(instruction);
          return;
        }
        setLog(current => [...current, {
          role: "assistant",
          text: result.reply || "我没有把握回答这个问题；可以问毛利与红线、总价构成、版本差异或下一步。",
          warnings: result.warnings, references,
        }]);
        clearSent(instruction);
        return;
      }
      // 编辑阶段：纯答疑不改价，直接展示解释
      if (result.intent === "consult") {
        setLog(current => [...current, {
          role: "assistant",
          text: result.reply || "这次只做了说明，报价保持不变。",
          warnings: result.warnings, references,
        }]);
        clearSent(instruction);
        return;
      }
      const preview = previewCopilotActions(snapshot, result.actions);
      if (!preview.changes.length) {
        setLog(current => [...current, {
          role: "assistant", text: `${result.reply || "这次没有实际变更。"} 报价保持不变。`, warnings: result.warnings, references,
        }]);
        clearSent(instruction);
        return;
      }
      request.requestId = consumedTaskId.current ?? request.requestId;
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
    // 收起不是用户对提案的决策，不写对话；后台任务保留、重开可继续查看（恢复逻辑本身会提示）。
    cancel("", { abort: false, silent: true });
    onClose();
  }

  const inputDisabled = disabled || isGenerating;
  const sendDisabled = inputDisabled || proposal !== null;
  /** 待确认提案时允许打字、只禁发送；提示语挂在输入框内。 */
  const draftLockedByProposal = proposal !== null && !isGenerating;
  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen) close(); }}>
      <DialogContent
        showCloseButton={false}
        className="bottom-3 left-auto right-3 top-auto flex h-[80dvh] max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl border-zinc-200 bg-white p-0 shadow-2xl sm:bottom-6 sm:right-6 sm:max-w-[560px] print:hidden"
        onOpenAutoFocus={event => {
          returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          if (!inputDisabled) { event.preventDefault(); inputRef.current?.focus(); }
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
        }}
      >
        <header className="shrink-0 border-b border-zinc-100 bg-white px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600 ring-1 ring-red-100" aria-hidden>
              <FdeAssistantMark className="size-6" />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-[15px] font-semibold leading-6 text-zinc-900">报价参谋</DialogTitle>
              <DialogDescription className="text-[11px] leading-5 text-zinc-500">{consultOnly ? "看懂报价，核对风险" : "改动确认后应用"}</DialogDescription>
            </div>
            <DialogClose asChild>
              <button type="button" className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-200" aria-label="关闭对话">
                <X className="size-4" aria-hidden />
              </button>
            </DialogClose>
          </div>
        </header>

        <div role="log" aria-label="报价参谋对话记录" aria-live="polite" aria-relevant="additions text" className="min-h-0 flex-1 overflow-y-auto bg-white">
          {reviewSummary}
          {/* 恢复/后台运行中的任务即使 log 为空也要显示思考气泡，不能只留静态引导页 */}
          {log.length === 0 && !isGenerating ? (
            <IntroPanel stage={stage} priceBookVersion={priceBookVersion} itemCount={consultOnly ? null : items.length} onAsk={question => void send(question)} disabled={sendDisabled} />
          ) : (
            <div className="space-y-4 p-4">
              {log.map((message, index) => (
                message.role === "user" ? (
                  <div key={index} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-md border border-red-100 bg-gradient-to-br from-red-50 to-red-50/70 px-3.5 py-2.5 text-[12.5px] leading-6 text-red-800 shadow-[0_8px_18px_-16px_rgba(220,38,38,.55)]">
                      {message.text}
                    </div>
                  </div>
                ) : (
                  <div key={index} className="flex gap-2.5">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-red-50 to-white text-red-600 ring-1 ring-red-100 shadow-sm">
                      <FdeAssistantMark className="size-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="mb-1 text-[10px] font-medium tracking-[0.02em] text-zinc-400">报价参谋</p>
                      <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tl-md border border-zinc-200 bg-white px-3.5 py-2.5 text-[12.5px] leading-6 text-zinc-700">
                        {message.text}
                      </div>
                      {message.undoToken && message.undoToken === undoToken && (
                        <button type="button" onClick={() => undoLastApply(message)}
                          className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-red-100 bg-red-50/60 px-2.5 py-1 text-[11px] text-red-700 transition-colors hover:border-red-200 hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-300">
                          撤销本次修改
                        </button>
                      )}
                      {message.preview && <ChangePreview preview={message.preview} />}
                      {message.references && <Citations references={message.references} />}
                      <Warnings warnings={message.warnings} />
                    </div>
                  </div>
                )
              ))}

              {proposal && (
                <section aria-label="待确认的报价修改" className="rounded-2xl border border-red-100 bg-red-50/30 p-3.5">
                  <div className="flex items-center gap-2">
                    <span className="flex size-6 items-center justify-center rounded-md bg-red-50 text-red-600 ring-1 ring-red-100">
                      <ReceiptText className="size-3" aria-hidden="true" />
                    </span>
                    <h3 className="text-[13px] font-semibold text-zinc-900">确认本次修改</h3>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-zinc-500">核对实际变更和总价后，一次应用全部修改；应用后可在报价明细处撤销。</p>
                  <ChangePreview preview={proposal.preview} />
                  <Warnings warnings={proposal.warnings} />
                  <div className="mt-3 flex justify-end gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => cancel(CANCEL_MESSAGE)}>取消修改</Button>
                    <Button type="button" size="sm" disabled={disabled} onClick={() => { if (proposalRef.current) apply(proposalRef.current); }}>确认应用</Button>
                  </div>
                </section>
              )}

              {isGenerating && (
                <div className="flex gap-2.5" role="status">
                  <span className="relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-red-50 to-white text-red-600 ring-1 ring-red-100 shadow-sm">
                    <FdeAssistantMark className="size-5" aria-hidden="true" />
                    <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-red-500 animate-pulse motion-reduce:animate-none" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="mb-1 flex items-center gap-2 text-[10px] font-medium text-zinc-400">
                      报价参谋
                      <span className="rounded-full bg-red-50 px-1.5 py-0.5 text-[9px] text-red-600">{copilot.progressText ? "正在生成" : "正在思考"}</span>
                      {waitedSeconds > 0 && <span className="tabular-nums text-zinc-400">已等待 {waitedSeconds}s</span>}
                    </p>
                    <div className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-2xl rounded-tl-md border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-[12.5px] leading-6 text-zinc-600">
                      {copilot.progressText || (consultOnly ? "正在整理答复…" : "正在理解修改要求…")}
                      <span aria-hidden="true" className="ml-1 inline-block h-3.5 w-1 animate-pulse rounded-sm bg-red-500 align-middle" />
                    </div>
                    {waitedSeconds >= 10 && !copilot.isSubmitting && (
                      <p className="mt-1 px-0.5 text-[10.5px] text-zinc-400">稍等不影响结果：可以关闭此窗口或离开页面，任务会保留，回来可继续查看。</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {disabled && <p role="status" className="shrink-0 border-t border-zinc-100 px-4 py-2 text-[11px] text-zinc-500">当前报价正在处理，请稍后再问。</p>}
        {log.length > 0 && (
          <div className="scrollbar-none flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-zinc-100 bg-zinc-50/70 px-3 py-2">
            {QUICK_CMDS[stage].map(command => (
              <button key={command} type="button" onClick={() => void send(command)} disabled={sendDisabled}
                className="shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-600 transition-colors hover:border-red-200 hover:text-red-700 disabled:opacity-50">
                {command}
              </button>
            ))}
          </div>
        )}
        <QuoteAiTaskStatus task={copilot} compact />
        <form className="shrink-0 border-t border-zinc-200/80 bg-gradient-to-b from-white to-zinc-50/60 p-3" onSubmit={event => { event.preventDefault(); if (!sendDisabled) void send(input); }}>
          <div className="flex items-center gap-2 rounded-2xl border border-zinc-200 bg-white py-1.5 pl-3.5 pr-1.5 shadow-[0_10px_24px_-20px_rgba(24,24,27,.55)] transition-all duration-200 focus-within:border-red-200 focus-within:shadow-[0_0_0_4px_rgba(254,226,226,.6)]">
            <Input
              ref={inputRef}
              aria-label={consultOnly ? "向报价参谋提问" : "给报价参谋的改单要求"}
              value={input}
              onChange={event => setInput(event.target.value)}
              placeholder={draftLockedByProposal
                ? "上一条修改待确认：请先确认或取消，再发送新的要求…"
                : consultOnly ? "问毛利、红线、总价构成或下一步…" : "说改单：打 9 折、第一项改 10 人天…"}
              maxLength={1000}
              disabled={inputDisabled}
              aria-describedby={draftLockedByProposal ? "copilot-draft-note" : undefined}
              className="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 text-[12.5px] shadow-none focus-visible:ring-0"
            />
            {isGenerating ? (
              <button
                type="button"
                aria-label="终止本次生成"
                title={copilot.isSubmitting ? "任务正在提交，稍候可终止" : "终止本次生成"}
                disabled={copilot.isSubmitting}
                onClick={() => { void copilot.cancel().then(() => cancel(CANCEL_MESSAGE)).catch(() => setLog(current => [...current, { role: "assistant", text: "终止请求尚未送达后台，请稍后再试；已有内容不变。" }])); }}
                className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-red-600 to-red-800 text-white shadow-[0_0_0_3px_rgba(254,226,226,.85),0_8px_18px_-8px_rgba(220,38,38,.7)] transition-all duration-200 hover:from-red-700 hover:to-red-900 hover:shadow-[0_0_0_4px_rgba(254,226,226,.95),0_10px_20px_-8px_rgba(220,38,38,.8)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 active:scale-95 disabled:cursor-default disabled:opacity-60 disabled:active:scale-95"
              >
                <FdeStopGlyph className="size-5" />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="发送给报价参谋"
                title={draftLockedByProposal ? "上一条修改待确认，请先确认或取消" : "发送给报价参谋"}
                disabled={sendDisabled || !input.trim()}
                className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-red-500 to-red-700 text-white shadow-[0_8px_18px_-8px_rgba(220,38,38,.65)] ring-1 ring-red-500/30 transition-all duration-200 hover:from-red-600 hover:to-red-800 hover:shadow-[0_10px_22px_-8px_rgba(220,38,38,.75)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 active:scale-95 disabled:from-zinc-200 disabled:to-zinc-200 disabled:text-zinc-400 disabled:shadow-none disabled:ring-zinc-200 disabled:active:scale-100"
              >
                <FdeSendGlyph className="size-[18px]" />
              </button>
            )}
          </div>
          <p id="copilot-draft-note" className="mt-2 px-1 text-[10px] leading-4 text-zinc-400">
            {draftLockedByProposal
              ? "上一条修改待确认：请先确认或取消，再发送新的要求。"
              : "改价会先给变更预览；应用后可在明细处撤销。回答会标注价目表与团队记忆引用。"}
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}
