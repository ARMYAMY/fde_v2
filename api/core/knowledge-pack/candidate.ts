import { createHash } from "node:crypto";

// The identity comes from the persisted analysis, never the text or position in an editable list.
export function candidateKey(resultId:string,domain:"customer"|"project",field:string,identity:string) {
  if (![resultId,field,identity].every(part => part.trim().length > 0)) throw Error("候选来源不完整");
  const bytes = JSON.stringify([resultId,domain,field,identity]);
  return createHash("sha256").update(bytes).digest("hex");
}
