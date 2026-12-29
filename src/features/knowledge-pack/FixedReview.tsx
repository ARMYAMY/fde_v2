import { useRef, useState } from "react";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { trpc } from "@/providers/trpc";
import { createBusinessId } from "@/lib/businessId";

type Props = { actorId:number; source:VisitMaterialResultReference };
type Choice = "defer"|"reject"|"adopt";
type Submission = {reviewId:string;expectedReviewVersion:number;requestId:string;
  expectedArchive?:string;decisions:Array<{candidateKey:string;decision:Choice}>};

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
  const [editingVersion,setEditingVersion] = useState<number|null>(null);
  const [archive,setArchive] = useState<string>();
  const [pending,setPending] = useState<Submission|null>(null);
  const lock = useRef(false);
  const review = query.data;
  const changed = editingVersion !== null && (editingVersion !== review?.version || archive!==review?.archiveToken);
  const blocked = !pending && (changed || review?.stale || (!!review && !Object.keys(choices).length));
  async function submit() {
    if (lock.current || blocked) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (!review && !pending) await client.knowledgePack.prepareReview.mutate(source);
      else {
        const input = pending ?? {reviewId:review!.reviewId,expectedReviewVersion:review!.version,expectedArchive:archive,
          requestId:createBusinessId(),decisions:Object.entries(choices).map(([candidateKey,decision])=>
            ({candidateKey,decision}))};
        const prior = pending ? await client.knowledgePack.getReceipt.query({requestId:input.requestId}) : null;
        if (prior && (prior.requestId !== input.requestId || prior.reviewId !== input.reviewId ||
          prior.reviewVersion !== input.expectedReviewVersion + 1 ||
          prior.customerGroupId !== source.customerGroupId || prior.visitId !== source.visitId)) {
          setError("回执与本次核对不匹配，请重新读取。");
          return;
        }
        if (!prior && (!review || review.stale || review.reviewId !== input.reviewId ||
          review.version !== input.expectedReviewVersion)) {
          setError("核对记录已更新，未重复提交。请重新读取后核对。");
          return;
        }
        setPending(input);
        if (!prior) await client.knowledgePack.adopt.mutate(input);
        setPending(null);
        setEditingVersion(null);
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
    {changed && !pending && <p role="alert">核对记录已更新，请重新读取后再选择。</p>}
    <fieldset disabled={busy || !!pending || changed || review?.stale} className="grid gap-3">
      {review?.candidates.map(c=><article key={c.candidateKey} className="border-t py-3">
        <p className="whitespace-pre-wrap break-words">{c.content}</p>
        {c.evidence && <blockquote className="text-sm text-zinc-600">原文 · {c.evidence.quote}</blockquote>}
        {c.status === "adopt" || c.status === "reject" ? <span>{c.status==="adopt"?"已采纳":"已拒绝"}</span> :
          <select aria-label={"核对决定 "+c.content} value={choices[c.candidateKey] ?? ""}
            onChange={e=>{
              const next = {...choices};
              if (e.target.value) next[c.candidateKey] = e.target.value as Choice;
              else delete next[c.candidateKey];
              setEditingVersion(Object.keys(next).length ? editingVersion ?? review.version : null);
              setArchive(review.archiveToken);
              setChoices(next);
            }}>
            <option value="">{c.status==="defer" ? "保持暂缓" : "暂不处理"}</option>
            {c.adoption && <option value="adopt">{c.adoption==="need" ? "新增到客户核心诉求" : "新增到客户承诺"}</option>}
            <option value="defer">暂缓</option><option value="reject">拒绝本项</option>
          </select>}
        {!c.adoption && c.status!=="adopt" && c.status!=="reject" &&
          <p className="text-xs text-zinc-500">此项暂不支持直接新增。已有承诺的修改或补证请在原拜访核对。</p>}
      </article>)}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <div className="kp-actions">
      <button type="button" disabled={busy} onClick={()=>{
        setChoices({}); setEditingVersion(null); setPending(null); setError(""); void query.refetch();
      }}>重新读取</button>
      <button type="button" disabled={busy || blocked}
        onClick={()=>void submit()}>{pending ? "查回执并重试" : review ? "保存核对决定" : "开始核对"}</button>
    </div>
  </section>;
}
