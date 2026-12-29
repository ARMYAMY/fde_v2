import type { z } from "zod";
import { reviewRound, type decision } from "../../contracts/knowledgeReview";

type Candidate = {
  candidateKey:string; kind:"customer"|"commitment"|"overview"|"requirement"|"task"|"risk"|"original";
  status:"pending"|"defer"|"adopt"|"reject"; version?:number; conflict?:boolean;
};
export type Review = {
  reviewId:string; version:number; scope:"customer"|"both"|"project";
  candidates:Candidate[]; projectId?:number; customerGroupId?:number;
};
type Requirement = {id:number;projectId:number;status:string;deleted:boolean};

// The caller loads the frozen candidates and authorized requirement rows inside the write transaction.
// A same-request replay must be resolved before checking the now-advanced review version.
export function decideRound(review:Review,raw:unknown,requirements:Requirement[]) {
  const round = reviewRound.parse(raw);
  if (review.reviewId !== round.reviewId || review.version !== round.expectedReviewVersion)
    throw Error("核对版本已变化，请刷新");
  const rows = new Map(review.candidates.map(c => [c.candidateKey,c]));
  if (rows.size !== review.candidates.length) throw Error("候选身份重复");
  const chosen = new Map<string,z.infer<typeof decision>>();
  const customer:string[] = [];
  const project:string[] = [];
  for (const d of round.decisions) {
    const current = rows.get(d.candidateKey);
    if (!current || chosen.has(d.candidateKey) || current.status === "adopt" || current.status === "reject")
      throw Error("候选不存在、重复或已处理");
    const isCustomer = current.kind === "customer" || current.kind === "commitment";
    if ((review.scope === "customer" && !isCustomer) || (review.scope === "project" && isCustomer))
      throw Error("候选超出核对范围");
    if (d.expectedVersion !== current.version) throw Error("条目版本已变化");
    if (d.requirementRef && (current.kind !== "task" || d.decision !== "adopt"))
      throw Error("仅采纳任务时可关联需求");
    if (d.decision === "adopt") {
      if (current.conflict) throw Error("请先解决冲突");
      (isCustomer ? customer : project).push(d.candidateKey);
    }
    chosen.set(d.candidateKey,d);
  }
  if (project.length && !review.customerGroupId && !customer.length)
    throw Error("新项目必须关联已授权客户");
  for (const candidateKey of project) {
    if (rows.get(candidateKey)?.kind !== "task") continue;
    const target = chosen.get(candidateKey)?.requirementRef;
    if (!target) throw Error("任务必须关联一条需求");
    if ("candidateKey" in target) {
      if (rows.get(target.candidateKey)?.kind !== "requirement" ||
        chosen.get(target.candidateKey)?.decision !== "adopt") throw Error("请同时采纳关联需求");
    } else if (!review.projectId || !requirements.some(r => r.id === target.id &&
      r.projectId === review.projectId && !r.deleted && ["confirmed","in_progress"].includes(r.status))) {
      throw Error("需求不可关联");
    }
  }
  const remaining = review.candidates.flatMap(c => {
    const status = chosen.get(c.candidateKey)?.decision ?? c.status;
    return status === "pending" || status === "defer" ? [{candidateKey:c.candidateKey,status}] : [];
  });
  return {reviewId:review.reviewId,reviewVersion:review.version+1,requestId:round.requestId,
    decisions:round.decisions,customer,project,remaining};
}
