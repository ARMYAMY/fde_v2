import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { useConfirm } from "@/components/common/AppConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Zap } from "lucide-react";
import { cn } from "@/lib/utils";

const SOURCE_LABEL: Record<string, string> = {
  builder_snapshot: "AI 估算快照",
  manual: "手动基准",
  legacy_unknown: "旧记录·基准未知",
};

/**
 * 结项复盘自进化：录入「报价人天 vs 实际消耗人天」样本，
 * 只有绑定报价版本、基线与范围可追溯且经确认的独立项目才参与校准。
 */
export function QuoteRetroPanel({ quoteId, revisionNo, canManage }: { quoteId: number; revisionNo: number | null; canManage: boolean }) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const [actualDays, setActualDays] = useState("25");
  const [note, setNote] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualDays, setManualDays] = useState("");
  const [manualBoost, setManualBoost] = useState("1");
  const [manualReason, setManualReason] = useState("");

  const list = trpc.quote.retro.list.useQuery(undefined, { retry: false });
  const invalidate = () => utils.quote.retro.list.invalidate();
  const add = trpc.quote.retro.add.useMutation({ onSuccess: async () => { await invalidate(); setNote(""); } });
  const confirm = trpc.quote.retro.confirm.useMutation({ onSuccess: () => invalidate() });
  const remove = trpc.quote.retro.remove.useMutation({ onSuccess: () => invalidate() });
  const calibrate = trpc.quote.retro.calibrate.useMutation({ onSuccess: () => invalidate() });

  const samples = list.data?.samples ?? [];
  const profiles = list.data?.profiles ?? [];
  const manual = manualOpen && manualDays.trim() !== "" && manualReason.trim() !== ""
    ? { uncalibratedDays: Number(manualDays), appliedBoost: Number(manualBoost) || 1, reason: manualReason.trim() }
    : undefined;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-zinc-900">结项工时复盘 <span className="ml-1.5 text-xs font-normal text-zinc-500">管理员维护；只有确认过的独立项目参与学习</span></p>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-zinc-500">按已保存的报价版本对比「当时人天 vs 实际人天」。未编辑过的 AI 估算会自动关联原始基线；人工改过范围的版本需填写手动基准。校准只作用于相同 Builder 版本和服务类型的后续估算。</p>
        </div>
        <Button size="sm" disabled={calibrate.isPending} onClick={() => calibrate.mutate()}>
          <Zap className="size-3.5" />{calibrate.isPending ? "发布中…" : "发布校准"}
        </Button>
      </header>

      {canManage && (
        <form
          className="grid gap-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 sm:grid-cols-3"
          onSubmit={event => {
            event.preventDefault();
            if (revisionNo == null) return;
            add.mutate({
              quoteId, revisionNo,
              actualDays: Number(actualDays) || 1,
              confirmed: true,
              note: note.trim() || undefined,
              ...(manual ? { manualBaseline: manual } : {}),
            });
          }}
        >
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-600">关联报价版本</label>
            <p className="rounded border border-zinc-200 bg-white px-2 py-1.5 text-sm tabular-nums text-zinc-600">报价 #{quoteId} · v{revisionNo ?? "—"}</p>
            {revisionNo == null && <p className="mt-1 text-[11px] text-amber-700">请先打开一个报价版本再录入。</p>}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-600">实际消耗人天</label>
            <Input type="number" min={0.5} step={0.5} value={actualDays} onChange={event => setActualDays(event.target.value)} required className="tabular-nums" />
          </div>
          <div className="flex items-end">
            <Button type="submit" className="w-full" variant="outline" disabled={add.isPending || revisionNo == null || (manualOpen && !manual)}>
              {add.isPending ? "录入中…" : "+ 录入并确认"}
            </Button>
          </div>
          <div className="sm:col-span-3">
            <Input value={note} onChange={event => setNote(event.target.value)} placeholder="偏差归因（选填），例如：机房离线依赖包审批额外耗时 6 人天" maxLength={500} />
          </div>
          <div className="sm:col-span-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-600">
              <input type="checkbox" checked={manualOpen} onChange={event => setManualOpen(event.target.checked)} className="rounded border-zinc-300 text-red-600 focus:ring-red-500" />
              该版本人工改过工作量，需要手动填写当时未校准基准
            </label>
            {manualOpen && (
              <div className="mt-2 grid gap-2 sm:grid-cols-[8rem_7rem_minmax(0,1fr)]">
                <div><label className="mb-1 block text-[11px] text-zinc-500">未校准人天</label><Input type="number" min={0.5} step={0.5} value={manualDays} onChange={event => setManualDays(event.target.value)} aria-label="手动未校准人天" /></div>
                <div><label className="mb-1 block text-[11px] text-zinc-500">当时校准系数</label><Input type="number" min={0.8} max={2} step={0.01} value={manualBoost} onChange={event => setManualBoost(event.target.value)} aria-label="手动当时校准系数" /></div>
                <div><label className="mb-1 block text-[11px] text-zinc-500">基准原因（必填）</label><Input value={manualReason} onChange={event => setManualReason(event.target.value)} placeholder="例如：客户追加了权限模块，原估算不可比" maxLength={300} aria-label="手动基准原因" /></div>
              </div>
            )}
          </div>
        </form>
      )}

      {add.error && (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900">
          录入失败：{add.error.message}
          {/基线/.test(add.error.message) && <button type="button" className="ml-2 font-medium underline underline-offset-2" onClick={() => setManualOpen(true)}>填写手动基准</button>}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-zinc-200">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-200 bg-zinc-50/70 text-[11px] text-zinc-500">
              <th className="px-3 py-2">报价 / 客户</th>
              <th className="px-3 py-2">基准来源</th>
              <th className="px-3 py-2 text-right">当时人天</th>
              <th className="px-3 py-2 text-right">实际人天</th>
              <th className="px-3 py-2 text-right">偏差</th>
              <th className="px-3 py-2">学习状态</th>
              {canManage && <th className="px-3 py-2 text-center">操作</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {samples.map(sample => {
              const deviation = sample.quotedDays > 0 ? sample.actualDays / sample.quotedDays : 1;
              return (
                <tr key={sample.id} className="align-top">
                  <td className="px-3 py-2.5">
                    <p className="text-zinc-800">{sample.project}</p>
                    <p className="mt-0.5 text-[11px] text-zinc-500">#{sample.quoteId ?? "—"} · v{sample.revisionNo ?? "—"}{sample.note ? ` · ${sample.note}` : ""}</p>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-zinc-600">
                    {SOURCE_LABEL[sample.baselineSource] ?? sample.baselineSource}
                    {sample.baselineSource !== "legacy_unknown" && sample.uncalibratedDays != null && <p className="mt-0.5 text-[11px] text-zinc-500">未校准 {sample.uncalibratedDays} 人天{sample.appliedBoost ? ` · 系数 ${sample.appliedBoost}x` : ""}</p>}
                    {sample.baselineNote && <p className="mt-0.5 break-words text-[11px] text-zinc-500">{sample.baselineNote}</p>}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-zinc-600">{sample.quotedDays}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-zinc-600">{sample.actualDays}</td>
                  <td className={cn("px-3 py-2.5 text-right tabular-nums", deviation > 1 ? "text-rose-700" : deviation < 1 ? "text-emerald-700" : "text-zinc-600")}>{(deviation * 100).toFixed(0)}%</td>
                  <td className="px-3 py-2.5 text-xs">
                    {sample.eligible ? <span className="inline-flex items-center gap-1 text-emerald-700"><Check className="size-3" />已参与学习</span> : <span className="text-zinc-500">{sample.confirmed ? sample.eligibilityReason : "待确认：核对实际工时与范围后确认"}</span>}
                  </td>
                  {canManage && (
                    <td className="px-3 py-2.5 text-center">
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {!sample.confirmed && sample.baselineSource !== "legacy_unknown" && (
                          <button type="button" onClick={() => confirm.mutate({ id: sample.id })} disabled={confirm.isPending} className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50">确认</button>
                        )}
                        <button type="button" onClick={() => { void confirmDialog({ title: "删除这条复盘样本？", description: "已发布的校准需要重新发布才会应用变化。", confirmLabel: "确认删除", tone: "danger" }).then(confirmed => { if (confirmed) remove.mutate({ id: sample.id }); }); }} disabled={remove.isPending} className="text-xs text-zinc-500 hover:text-rose-600 disabled:opacity-50">删除</button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
            {samples.length === 0 && (
              <tr><td colSpan={canManage ? 7 : 6} className="px-4 py-8 text-center text-sm text-zinc-500">还没有可学习的复盘样本。打开已保存的报价版本，录入实际人天后点「录入并确认」。</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {profiles.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-zinc-700">已发布校准（按估算类型分组）</p>
          {profiles.map(profile => (
            <div key={profile.profileKey} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-600">
              <span className="font-mono text-[11px] text-zinc-500">{profile.profileKey}</span>
              <span className="tabular-nums">系数 <strong className="text-zinc-900">{profile.ready ? `${profile.boost.toFixed(2)}x` : "未启用"}</strong> · {profile.samples} 个独立项目 · 偏差 {profile.avgDeviation.toFixed(2)}x{!profile.ready ? " · 样本不足，保留原始估算" : ""}</span>
              <span className="font-mono text-[10px] text-zinc-400">{profile.version}</span>
            </div>
          ))}
        </div>
      )}

      {calibrate.data && (
        <p role="status" className="rounded-lg bg-zinc-50 px-3 py-2 text-xs leading-5 text-zinc-600">
          校准发布完成：{calibrate.data.profiles.map(profile => `${profile.profileKey} ${profile.ready ? `${profile.boost.toFixed(2)}x（${profile.samples} 个项目）` : "样本不足未启用"}`).join("；") || `基于 ${calibrate.data.samples} 个样本，系数 ${calibrate.data.boost.toFixed(2)}x`}。下次估算将按对应分组生效。
        </p>
      )}
      {calibrate.error && <p role="alert" className="text-sm text-red-600">校准发布失败：{calibrate.error.message}</p>}
      {list.error && <p role="alert" className="text-sm text-red-600">复盘列表加载失败：{list.error.message}</p>}
    </section>
  );
}
