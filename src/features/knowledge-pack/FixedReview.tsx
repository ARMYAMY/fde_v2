import { useRef, useState } from "react";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { trpc } from "@/providers/trpc";

type Props = { actorId:number; source:VisitMaterialResultReference };
type Choice = "defer"|"reject";
type Submission = {reviewId:string;expectedReviewVersion:number;requestId:string;
  decisions:Array<{candidateKey:string;decision:Choice}>};

export function FixedReview(props:Props) {
  const r = props.source;
  return <ReviewSession key={[props.actorId,r.customerGroupId,r.visitId,r.batchId,r.version,r.taskId,r.summaryId].join("-")}
    {...props}/>;
}

function ReviewSession({source}:Props) {
  const client = trpc.useUtils().client;
  const query = trpc.knowledgePack.getReview.useQuery({source},{retry:false,staleTime:0,gcTime:0});
  const [choices,setChoices] = useState<Record<string,Choice>>({});
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const editingVersion = useRef<number|null>(null);
  const pending = useRef<Submission|null>(null);
  const lock = useRef(false);
  const review = query.data;
  async function submit() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (!review) await client.knowledgePack.prepareReview.mutate(source);
      else {
        const input = pending.current ?? {reviewId:review.reviewId,expectedReviewVersion:editingVersion.current ?? review.version,
          requestId:crypto.randomUUID(),decisions:Object.entries(choices).map(([candidateKey,decision])=>
            ({candidateKey,decision}))};
        const prior = pending.current ? await client.knowledgePack.getReceipt.query({requestId:input.requestId}) : null;
        pending.current = input;
        if (!prior) await client.knowledgePack.adopt.mutate(input);
        pending.current = null;
        editingVersion.current = null;
        setChoices({});
      }
      await query.refetch();
    } catch {
      setError("未能确认本次结果，请重试或重新读取，核对已保存的决定。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (query.isFetching || query.isPending) return <p role="status">正在恢复核对记录…</p>;
  if (query.isError) return <p role="alert">暂时无法读取核对记录。
    <button type="button" onClick={()=>void query.refetch()}>重新读取</button></p>;
  return <section className="kp-sheet" aria-label="固定资料核对">
    <h2>材料第 {source.version} 版 · 逐项核对</h2>
    {review?.stale && <p role="alert">来源已变化，请返回原拜访核对最新版本。</p>}
    {review && <p>已采纳和已拒绝的条目不能重复处理。暂缓项可下次继续核对。</p>}
    <fieldset disabled={busy || !!pending.current || review?.stale} className="grid gap-3">
      {review?.candidates.map(c=><article key={c.candidateKey} className="border-t py-3">
        <p className="whitespace-pre-wrap break-words">{c.content}</p>
        {c.evidence && <blockquote className="text-sm text-zinc-600">原文 · {c.evidence.quote}</blockquote>}
        {c.status === "adopt" || c.status === "reject" ? <span>{c.status==="adopt"?"已采纳":"已拒绝"}</span> :
          <select aria-label={"核对决定 "+c.content} value={choices[c.candidateKey] ?? ""}
            onChange={e=>{
              const next = {...choices};
              if (e.target.value) next[c.candidateKey] = e.target.value as Choice;
              else delete next[c.candidateKey];
              editingVersion.current = Object.keys(next).length ? editingVersion.current ?? review.version : null;
              setChoices(next);
            }}>
            <option value="">{c.status==="defer" ? "保持暂缓" : "暂不处理"}</option>
            <option disabled>采纳（等待正式入档接口）</option>
            <option value="defer">暂缓</option><option value="reject">拒绝本项</option>
          </select>}
      </article>)}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <div className="kp-actions">
      <button type="button" disabled={busy} onClick={()=>{
        setChoices({}); editingVersion.current=null; pending.current=null; setError(""); void query.refetch();
      }}>重新读取</button>
      <button type="button" disabled={busy || review?.stale || (!!review && !Object.keys(choices).length)}
        onClick={()=>void submit()}>{pending.current ? "查回执并重试" : review ? "保存核对决定" : "开始核对"}</button>
    </div>
  </section>;
}
