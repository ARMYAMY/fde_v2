import { useState } from "react";
import type { KnowledgeSnapshot } from "@contracts/customerKnowledge";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { trpc } from "@/providers/trpc";
import { CustomerKnowledge } from "@/features/customer/CustomerKnowledge";
import { FixedReview } from "./FixedReview";

type Entry = {actorId:number} & ({kind:"review";source:VisitMaterialResultReference} |
  {kind:"snapshot";customerGroupId:number});

// #382 owns the customerGroup procedure. Keep the dependent entry closed until
// the server reports both the registered procedure and the revision store.
type CustomerQueries = {
  knowledgeSnapshot?:{query:(input:{customerGroupId:number})=>Promise<KnowledgeSnapshot>};
};
export function ArchiveEntry(props:Entry) {
  const {client}=trpc.useUtils();
  const [state,setState]=useState<"closed"|"loading"|"open"|"unavailable"|"error">("closed");
  async function open() {
    setState("loading");
    try {
      const result=await client.knowledgePack.availability.query();
      setState(result[props.kind] ? "open" : "unavailable");
    } catch {setState("error");}
  }
  const title=props.kind==="review" ? "核对本次累计入档" : "查看客户累计档案";
  if (state!=="open") return <div className="my-3 text-sm">
    <button type="button" disabled={state==="loading"} onClick={()=>void open()}
      className="rounded-md border px-3 py-2 hover:bg-zinc-50">{state==="loading" ? "正在检查…" : title}</button>
    {state==="unavailable" && <p role="status">此功能尚未启用，原有记录不受影响。</p>}
    {state==="error" && <p role="alert">暂时无法读取，请重试。</p>}
  </div>;
  if (props.kind==="review") return <FixedReview actorId={props.actorId} source={props.source}/>;
  const queries:typeof client.customerGroup & CustomerQueries=client.customerGroup;
  return <CustomerKnowledge actorId={props.actorId} customerGroupId={props.customerGroupId} load={async input=>{
    if (!queries.knowledgeSnapshot) throw Error("客户累计查询尚未注册");
    return queries.knowledgeSnapshot.query(input);
  }}/>;
}
