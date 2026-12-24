import type { AppTransaction } from "../../queries/connection";
import { canEditGroupChild, type CustomerActor } from "../../services/customerPolicy";

// Bind both sides of adoption to the active transaction. A group association
// must use the same current ownership check as a new visit or a receipt replay.
export function customerAssociationIn(tx:AppTransaction) {
  return (actor:CustomerActor, groupId:number) => canEditGroupChild(actor,groupId,tx);
}
