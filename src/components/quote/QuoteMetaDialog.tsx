import { useEffect, useState } from "react";
import { useQuoteAiTask } from "@/hooks/useQuoteAiTask";
import { useQuoteInputDraft } from "@/hooks/useQuoteInputDraft";
import { QuoteAiTaskStatus } from "./QuoteAiTaskStatus";
import { PencilLine, Loader2, Sparkles } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog } from "@/components/ui/dialog";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";

type Props = {
  quoteId: number;
  title: string;
  customerName: string;
  customerGroupId: number | null;
  quoteType: "product" | "project";
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** 报价基本信息在线编辑：只改名称与客户，金额和历史版本保持不变。 */
export function QuoteMetaDialog({ quoteId, title, customerName, customerGroupId, quoteType, open, onOpenChange }: Props) {
  const utils = trpc.useUtils();
  const [draftTitle, setDraftTitle] = useQuoteInputDraft(`meta-title:${quoteId}`, title);
  const [draftCustomer, setDraftCustomer] = useQuoteInputDraft(`meta-customer:${quoteId}`, customerName);
  const [rewriteError, setRewriteError] = useState("");
  const [previousTitle, setPreviousTitle] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRewriteError("");
      setPreviousTitle(null);
    }
    // 对话框打开时同步最新标题与客户，由 open 变化驱动，非级联渲染。
  }, [open, title, customerName]);

  const save = trpc.quote.updateMeta.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.quote.get.invalidate({ quoteId }),
        utils.quote.list.invalidate(),
      ]);
      onOpenChange(false);
    },
  });

  const rewrite = useQuoteAiTask("rewrite", {
    scope: `meta:${quoteId}`, enabled: open,
    accept: input => input.text === draftTitle && input.context?.customerName === draftCustomer,
    onSuccess: result => {
      setPreviousTitle(draftTitle);
      setDraftTitle(result.suggestion);
      setRewriteError("");
    },
    onError: error => setRewriteError(error.message),
  });

  const customers = trpc.quote.customerOptions.useQuery(undefined, { enabled: open, retry: false });
  const canSave = draftTitle.trim().length > 0 && draftCustomer.trim().length > 0 && !save.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <QuoteDialogContent className="sm:max-w-xl">
        <QuoteAiTaskStatus task={rewrite} />
        <QuoteDialogHeader
          icon={PencilLine}
          title="编辑报价抬头"
          description="只修改名称和客户，金额、价目表版本与历史版本保持不变。"
        />
        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_236px]">
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="quote-meta-title" className="text-sm font-medium text-zinc-800">报价标题</label>
                <div className="flex items-center gap-2">
                  {previousTitle !== null && (
                    <button type="button" onClick={() => { setDraftTitle(previousTitle); setPreviousTitle(null); }} className="text-[11px] text-zinc-500 underline-offset-2 hover:text-zinc-800 hover:underline">撤销改写</button>
                  )}
                  <button
                    type="button"
                    disabled={rewrite.isPending}
                    onClick={() => rewrite.mutate({ kind: "title", text: draftTitle, context: { customerName: draftCustomer, quoteType, quoteId } })}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50"
                  >
                    {rewrite.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-red-600" />}
                    AI 改写
                  </button>
                </div>
              </div>
              <Input id="quote-meta-title" list="quote-meta-title-options" value={draftTitle} maxLength={200} onChange={event => { setDraftTitle(event.target.value); setPreviousTitle(null); }} />
              <p className="mt-1 text-[11px] text-zinc-500">显示在报价单「项目名称」栏。</p>
            </div>
            <div>
              <label htmlFor="quote-meta-customer" className="text-sm font-medium text-zinc-800">客户名称</label>
              <Input id="quote-meta-customer" className="mt-1.5" list="quote-meta-customer-options" value={draftCustomer} maxLength={200} onChange={event => setDraftCustomer(event.target.value)} />
              <p className="mt-1 text-[11px] text-zinc-500">显示在报价单「致」栏，并用于报价列表检索。</p>
              <datalist id="quote-meta-customer-options">{(customers.data ?? []).map(item => <option key={item.name} value={item.name} />)}</datalist>
            </div>
            {rewriteError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">AI 改写未完成：{rewriteError}</p>}
            {rewrite.data?.cautions.length ? <p className="rounded-lg bg-zinc-50 px-3 py-2 text-xs leading-5 text-zinc-500">改写提示：{rewrite.data.cautions.join("；")}</p> : null}
            {save.error && <p role="alert" className="text-sm text-red-700">保存失败：{save.error.message}</p>}
          </div>

          <aside className="rounded-xl border border-zinc-200 bg-zinc-50/80 p-4">
            <p className="text-[10px] font-medium tracking-[0.14em] text-zinc-500">抬头预览</p>
            <p className="mt-4 text-[10px] text-zinc-500">致 / TO</p>
            <p className="mt-1 break-words text-sm font-semibold text-zinc-900">{draftCustomer.trim() || "客户名称"}</p>
            <p className="mt-4 text-[10px] text-zinc-500">项目名称 / SUBJECT</p>
            <p className="mt-1 break-words text-xs font-medium leading-5 text-zinc-700">{draftTitle.trim() || "报价标题"}</p>
            <div className="mt-4 border-t border-dashed border-zinc-300 pt-2.5">
              <p className="text-[10px] leading-4 text-zinc-400">金额、明细与历史版本不受影响。</p>
            </div>
          </aside>
        </div>
        <QuoteDialogFooter className="flex-col sm:flex-row">
          <Button className="w-full sm:w-auto" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            className="w-full sm:w-auto"
            disabled={!canSave}
            onClick={() => {
              const match = (customers.data ?? []).find(item => item.name === draftCustomer.trim());
              save.mutate({
                quoteId,
                title: draftTitle.trim(),
                customerName: draftCustomer.trim(),
                customerGroupId: match?.customerGroupId ?? customerGroupId ?? null,
              });
            }}
          >
            {save.isPending && <Loader2 className="animate-spin" />}
            保存基本信息
          </Button>
        </QuoteDialogFooter>
      </QuoteDialogContent>
    </Dialog>
  );
}
