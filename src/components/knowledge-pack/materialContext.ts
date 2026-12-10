import type { VisitMaterialReference, VisitMaterialVisit } from "@contracts/visitMaterialOrganization";

export type MaterialContext = { kind: "append"; ref: VisitMaterialVisit; returnTo: string | null }
  | { kind: "review"; ref: VisitMaterialReference; taskId?: number; resultId?: number; returnTo: string | null };
const fields = ["customerGroupId", "visitId", "batchId", "materialVersion", "taskId", "resultId", "action"];
export function parseMaterialContext(search: string): MaterialContext | null | "invalid" {
  const params = new URLSearchParams(search);
  if (!fields.some(key => params.has(key))) return null;
  if (fields.some(key => params.getAll(key).length > 1)) return "invalid";
  const id = (key: string) => {
    const value = params.get(key);
    const number = value && /^\d+$/.test(value) ? Number(value) : 0;
    return Number.isSafeInteger(number) && number > 0 ? number : 0;
  };
  const ref = { customerGroupId: id("customerGroupId"), visitId: id("visitId") };
  if (!ref.customerGroupId || !ref.visitId) return "invalid";
  const returnTo = params.get("returnTo");
  if (params.get("action") === "append") return { kind: "append", ref, returnTo };
  if (params.has("action") || !id("batchId") || !id("materialVersion")) return "invalid";
  if (["taskId", "resultId"].some(key => params.has(key) && !id(key))) return "invalid";
  return { kind: "review", ref: { ...ref, batchId: id("batchId"), version: id("materialVersion") },
    taskId: id("taskId") || undefined, resultId: id("resultId") || undefined, returnTo };
}

export function materialReturnPath(context: MaterialContext, visit?: { slug: string; name: string }) {
  const value = context.returnTo;
  if (value?.startsWith("/customers/") && !value.includes("\\") && !Array.from(value).some(char => char.charCodeAt(0) < 32)) {
    const url = new URL(value, "https://fixture.invalid");
    if (url.origin === "https://fixture.invalid" && url.pathname.startsWith("/customers/") && url.searchParams.get("groupId") === String(context.ref.customerGroupId)
        && (!visit || url.searchParams.get("visit") === visit.slug)) return url.pathname + url.search;
  }
  return visit ? `/customers/${encodeURIComponent(visit.name)}?${new URLSearchParams({
    groupId: String(context.ref.customerGroupId), view: "visits", visit: visit.slug,
  })}` : "/customers";
}

export function materialReviewPath(ref: VisitMaterialReference, returnTo?: string | null) {
  const params = new URLSearchParams({ customerGroupId: String(ref.customerGroupId), visitId: String(ref.visitId),
    batchId: String(ref.batchId), materialVersion: String(ref.version) });
  if (returnTo) params.set("returnTo", returnTo);
  return `/process-recording?${params}`;
}
