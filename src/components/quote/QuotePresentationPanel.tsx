import { useEffect, useState } from "react";
import { QuotePresentationSchema } from "@contracts/quote";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { useQuoteInputDraft } from "@/hooks/useQuoteInputDraft";
import { QuoteAiTaskStatus } from "./QuoteAiTaskStatus";
import { Check, ChevronDown, Loader2, RotateCcw, Sparkles, Wand2 } from "lucide-react";
import type { QuotePresentation } from "@contracts/quote";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type RewriteField = "notes" | "paymentTerms" | "deliveryScope";

type Props = {
  quoteId: number;
  customerName: string;
  quoteType: "product" | "project";
  totalCents: number;
  value: QuotePresentation | null | undefined;
  canEdit: boolean;
};

const EMPTY: QuotePresentation = {
  validUntil: "",
  contactName: "",
  contactPhone: "",
  contactEmail: "",
  paymentTerms: "",
  deliveryScope: "",
  notes: "",
  showLineExplanations: false,
};

export function QuotePresentationPanel({ quoteId, customerName, quoteType, totalCents, value, canEdit }: Props) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useQuoteInputDraft<QuotePresentation>(`presentation:${quoteId}`, { ...EMPTY, ...(value ?? {}) }, candidate => QuotePresentationSchema.safeParse(candidate).success);
  const [undo, setUndo] = useState<Partial<Record<RewriteField, string>>>({});
  const [saved, setSaved] = useState(false);
  const [rewriting, setRewriting] = useState<RewriteField | null>(null);
  const [rewriteError, setRewriteError] = useState("");

  useEffect(() => {
    if (value) setDraft(current => JSON.stringify(current) === JSON.stringify(EMPTY) ? { ...EMPTY, ...value } : current);
  }, [value, setDraft]);

  const save = trpc.quote.updatePresentation.useMutation({
    onSuccess: async () => {
      await utils.quote.get.invalidate({ quoteId });
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    },
  });

  const rewrite = useQuoteAiTask("rewrite", {
    scope: `presentation:${quoteId}`,
    accept: input => input.kind !== "title" && input.text === String(draft[input.kind] ?? "") && input.context?.customerName === customerName && input.context?.totalCents === totalCents,
    onSuccess: (result, input) => {
      if (input.kind === "title") return;
      const field = input.kind;
      setUndo(current => ({ ...current, [field]: String(draft[field] ?? "") }));
      setDraft(current => ({ ...current, [field]: result.suggestion }));
      setRewriteError("");
      setRewriting(null);
    },
    onError: error => {
      setRewriteError(error.message);
      setRewriting(null);
    },
  });

  function requestRewrite(kind: RewriteField) {
    setRewriting(kind);
    setRewriteError("");
    rewrite.mutate({
      kind,
      text: String(draft[kind as keyof QuotePresentation] ?? ""),
      context: { customerName, quoteType, totalCents, quoteId },
    });
  }

  function restore(kind: RewriteField) {
    const previous = undo[kind];
    if (previous === undefined) return;
    setDraft(current => ({ ...current, [kind]: previous }));
    setUndo(current => ({ ...current, [kind]: undefined }));
  }

  const dirty = JSON.stringify({ ...EMPTY, ...(value ?? {}) }) !== JSON.stringify(draft);
  const filled = [draft.validUntil, draft.contactName, draft.contactPhone, draft.contactEmail, draft.ownerPhone, draft.ownerEmail, draft.paymentTerms, draft.deliveryScope, draft.notes]
    .filter(item => String(item ?? "").trim().length > 0).length;

  return (
    <section className="rounded-2xl border border-zinc-200/80 bg-white print:hidden">
      <QuoteAiTaskStatus task={rewrite} />
      <details>
        <summary className="cursor-pointer list-none px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
                <Wand2 className="size-4" />
              </span>
              <div>
                <p className="text-sm font-medium text-zinc-800">报价单格式</p>
                <p className="mt-0.5 text-[11px] leading-5 text-zinc-500">设置有效期、联系人与条款；只影响报价单呈现，不改金额。</p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-zinc-500">
              <span className="rounded-full bg-zinc-100 px-2.5 py-1">已配置 {filled} / 9 项</span>
              {saved && <span className="animate-quote-pulse flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700"><Check className="size-3.5" />已保存</span>}
              {/* 与底部工作流卡片其他折叠行一致：右侧「展开 ▾」，展开后翻转并切成收起，不再用浏览器默认三角 */}
              <span className="inline-flex items-center gap-1">
                <span className="quote-flow-label-closed">展开</span>
                <span className="quote-flow-label-open">收起</span>
                <ChevronDown className="quote-flow-chevron size-3.5" />
              </span>
            </div>
          </div>
        </summary>

        <div className="grid gap-6 border-t border-zinc-100 p-5 lg:grid-cols-2">
          <div className="space-y-3.5">
            <PanelSectionTitle title="报价单信息" hint="显示在报价单抬头右侧" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[13px] text-zinc-700">
                报价有效期
                <Input type="date" className="mt-1.5" disabled={!canEdit} value={draft.validUntil ?? ""} onChange={event => setDraft(current => ({ ...current, validUntil: event.target.value }))} />
              </label>
              <label className="block text-[13px] text-zinc-700">
                联系人
                <Input className="mt-1.5" disabled={!canEdit} placeholder="例如：张工" value={draft.contactName ?? ""} onChange={event => setDraft(current => ({ ...current, contactName: event.target.value }))} />
              </label>
              <label className="block text-[13px] text-zinc-700">
                联系电话
                <Input className="mt-1.5" disabled={!canEdit} placeholder="手机或座机" value={draft.contactPhone ?? ""} onChange={event => setDraft(current => ({ ...current, contactPhone: event.target.value }))} />
              </label>
              <label className="block text-[13px] text-zinc-700">
                联系邮箱
                <Input className="mt-1.5" disabled={!canEdit} placeholder="name@company.com" value={draft.contactEmail ?? ""} onChange={event => setDraft(current => ({ ...current, contactEmail: event.target.value }))} />
              </label>
            </div>
            <label className="flex items-start gap-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-3 text-[13px] text-zinc-700">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[#d00018]"
                disabled={!canEdit}
                checked={draft.showLineExplanations}
                onChange={event => setDraft(current => ({ ...current, showLineExplanations: event.target.checked }))}
              />
              <span>
                在报价单中显示每行计价依据
                <span className="mt-1 block text-[11px] leading-5 text-zinc-500">适合需要解释金额来源的客户；内部成本始终不会显示。</span>
              </span>
            </label>

            <PanelSectionTitle title="乙方负责人联系方式" hint="打印在乙方签署栏；留空则显示空白签字线，不生成假数据" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[13px] text-zinc-700">
                负责人电话
                <Input className="mt-1.5" disabled={!canEdit} placeholder="待填写，例如 138 0000 0000" value={draft.ownerPhone ?? ""} onChange={event => setDraft(current => ({ ...current, ownerPhone: event.target.value }))} />
              </label>
              <label className="block text-[13px] text-zinc-700">
                负责人邮箱
                <Input className="mt-1.5" disabled={!canEdit} placeholder="待填写，例如 name@company.com" value={draft.ownerEmail ?? ""} onChange={event => setDraft(current => ({ ...current, ownerEmail: event.target.value }))} />
              </label>
            </div>
          </div>

          <div className="space-y-4">
            <PanelSectionTitle title="条款与说明" hint="打印在报价明细下方" />
            {([
              ["deliveryScope", "交付范围", "例如：含部署、培训与 3 个月运维支持。", 600],
              ["paymentTerms", "付款条款", "例如：签约后支付 50%，验收后支付 50%。", 600],
              ["notes", "客户备注", "例如：价格含税，不含差旅。", 600],
            ] as const).map(([kind, label, placeholder, maxLength]) => (
              <div key={kind}>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[13px] text-zinc-700">{label}</span>
                  <div className="flex items-center gap-2">
                    {undo[kind] !== undefined && (
                      <button type="button" onClick={() => restore(kind)} className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-800">
                        <RotateCcw className="h-3 w-3" />撤销改写
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        disabled={rewriting !== null}
                        onClick={() => requestRewrite(kind)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50"
                      >
                        {rewriting === kind ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-red-600" />}
                        AI 改写
                      </button>
                    )}
                  </div>
                </div>
                <Textarea
                  rows={2}
                  maxLength={maxLength}
                  disabled={!canEdit}
                  placeholder={placeholder}
                  value={draft[kind] ?? ""}
                  onChange={event => setDraft(current => ({ ...current, [kind]: event.target.value }))}
                />
                <p className="mt-1 text-right text-[10px] text-zinc-400">{(draft[kind] ?? "").length}/{maxLength}</p>
              </div>
            ))}
            {rewriteError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">AI 改写未完成：{rewriteError}</p>}
            {rewrite.data ? (
              <div className="flex flex-wrap items-center gap-2">
                {rewrite.data.source === "ai-agent" && (
                  <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] text-blue-600 ring-1 ring-blue-100">中台智能体</span>
                )}
                {rewrite.data.cautions.length > 0 && (
                  <p className="rounded-lg bg-zinc-50 px-3 py-2 text-xs leading-5 text-zinc-500">改写提示：{rewrite.data.cautions.join("；")}</p>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {save.error && <p role="alert" className="border-t border-red-100 px-5 py-3 text-sm text-red-700">保存失败：{save.error.message}</p>}
        {canEdit && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-5 py-3">
            <p className="text-[11px] text-zinc-500">{dirty ? "有未保存的修改" : "与当前报价单一致"}</p>
            <Button size="sm" className="bg-[#d00018] hover:bg-[#b00014]" disabled={!dirty || save.isPending} onClick={() => save.mutate({ quoteId, presentation: draft })}>
              {save.isPending && <Loader2 className="animate-spin" />}
              保存格式
            </Button>
          </div>
        )}
      </details>
    </section>
  );
}

function PanelSectionTitle({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-2 border-b border-zinc-100 pb-2">
      <h4 className="text-[13px] font-semibold text-zinc-900">{title}</h4>
      <span className="text-[10.5px] text-zinc-400">{hint}</span>
    </div>
  );
}
