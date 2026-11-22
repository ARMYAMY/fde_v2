import { useState } from "react";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trpc } from "@/providers/trpc";

export function QuoteApprovalSettings() {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [approver, setApprover] = useState("");
  const [version, setVersion] = useState(0);
  const settings = trpc.quote.approvalSettings.useQuery(undefined, { enabled: open, retry: false });
  const utils = trpc.useUtils();
  const save = trpc.quote.updateApprovalSettings.useMutation({ onSuccess: async () => {
    await Promise.all([utils.quote.approvalSettings.invalidate(), utils.quote.get.invalidate(), utils.quote.list.invalidate()]);
    setOpen(false);
  } });
  const [initialized, setInitialized] = useState(false);
  const data = settings.data;
  const amountCents = amount.trim() === "" ? null : Math.round(Number(amount) * 100);
  const validAmount = amountCents === null || (/^\d+(?:\.\d{1,2})?$/.test(amount.trim()) && amountCents > 0 && amountCents <= 1_000_000_000_000);
  const inputAmount = initialized ? amount : data?.amountCents != null ? String(data.amountCents / 100) : "";
  const inputApprover = initialized ? approver : data?.approverId == null ? "" : String(data.approverId);
  function startEditing() {
    if (!initialized && data) {
      setAmount(inputAmount);
      setApprover(inputApprover);
      setVersion(data.version);
      setInitialized(true);
    }
  }
  return (
    <div className="mb-4">
      <Button variant="outline" size="sm" aria-expanded={open} onClick={() => { setOpen(value => !value); setInitialized(false); save.reset(); }}>
        <Settings2 className="size-4" />审批设置
      </Button>
      {open && <form className="mt-2 flex flex-wrap items-end gap-3 rounded-xl border border-zinc-200 bg-white p-4" onSubmit={event => {
        event.preventDefault();
        if (data && initialized && validAmount) save.mutate({ amountCents, approverId: approver ? Number(approver) : null, version });
      }}>
        <label className="grid flex-1 gap-1 text-xs text-zinc-600">
          含税金额门槛（元）
          <Input inputMode="decimal" value={inputAmount} placeholder="留空关闭金额规则" disabled={!data || save.isPending} onChange={event => { startEditing(); setAmount(event.target.value); }} />
        </label>
        <label className="grid flex-1 gap-1 text-xs text-zinc-600">
          默认审批人
          <select value={inputApprover} className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-sm" disabled={!data || save.isPending} onChange={event => { startEditing(); setApprover(event.target.value); }}>
            <option value="">自动指派可用审批人</option>
            {data?.approverId && !data.approvers.some(item => item.id === data.approverId) && <option value={data.approverId} disabled>原审批人已不可用</option>}
            {data?.approvers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <Button type="submit" size="sm" disabled={!initialized || !validAmount || save.isPending}>保存审批设置</Button>
        {(save.error || settings.error || !validAmount) && <p className="basis-full text-xs text-red-700" role="alert">{save.error?.message ?? settings.error?.message ?? "请输入有效金额，最多两位小数。"}</p>}
      </form>}
    </div>
  );
}
