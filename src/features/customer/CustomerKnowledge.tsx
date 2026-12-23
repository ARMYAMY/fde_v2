import { useQuery } from "@tanstack/react-query";
import type { FactField, KnowledgeSnapshot } from "@contracts/customerKnowledge";

const labels:Record<FactField,string> = {
  overview:"总览", profile:"客户画像", need:"核心诉求", contact:"联系人",
  pain:"痛点", poc:"POC", talk:"话术",
};

type Props = {
  customerGroupId:number;
  actorId:number;
  load:(input:{customerGroupId:number}) => Promise<KnowledgeSnapshot>;
};

export function CustomerKnowledge({customerGroupId,actorId,load}:Props) {
  const query = useQuery({
    queryKey:["customer-knowledge",actorId,customerGroupId],
    queryFn:async () => {
      const snapshot = await load({customerGroupId});
      if (snapshot.customerGroupId !== customerGroupId) throw Error("客户不匹配");
      return snapshot;
    },
    retry:false, gcTime:0, refetchOnWindowFocus:true,
  });
  return <section className="rounded-xl border bg-white p-5" aria-label="客户累计档案">
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">客户累计档案</h2>
      <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}
        className="text-sm text-red-700">{query.isError ? "重新读取" : "刷新"}</button>
    </div>
    <p className="my-2 text-sm text-zinc-500">仅展示当前有权查看的已确认内容，单次拜访请查看沟通记录。</p>
    {query.isFetching ? <p role="status">正在读取累计档案…</p> :
      query.isError || !query.data ? <p role="alert">无法读取累计档案，请检查权限或重新读取。</p> :
      !query.data.items.length ? <p>暂无可见的已确认内容</p> :
      query.data.items.map(item => <article key={item.fieldKey+":"+item.itemId} className="border-t py-3">
        <h3 className="text-sm font-medium">{labels[item.fieldKey]} · 第 {item.revision} 版</h3>
        <p className="my-2 whitespace-pre-wrap break-words">{item.value}</p>
        <details className="text-xs text-zinc-600"><summary>查看来源（{item.sourceRefs.length}）</summary>
          {item.sourceRefs.map(s => <p key={s.visitId+":"+s.version}>
            拜访 #{s.visitId} · 批次 #{s.batchId} · 材料第 {s.version} 版
          </p>)}
        </details>
      </article>)}
  </section>;
}
