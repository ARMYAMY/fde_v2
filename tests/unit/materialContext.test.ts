import { expect, it } from "vitest";
import { materialReturnPath, materialReviewPath, parseMaterialContext } from "../../src/components/knowledge-pack/materialContext";

it("keeps new-visit entry separate and rejects partial or ambiguous existing references", () => {
  expect(parseMaterialContext("")).toBeNull();
  expect(parseMaterialContext("?unrelated=value")).toBeNull();
  for (const input of ["?visitId=1", "?customerGroupId=1&visitId=2&batchId=3", "?customerGroupId=1&visitId=2&batchId=3&materialVersion=0",
    "?customerGroupId=1&visitId=2&batchId=3&materialVersion=1&taskId=wrong", "?customerGroupId=1&visitId=2&batchId=3&materialVersion=1&visitId=4"])
    expect(parseMaterialContext(input)).toBe("invalid");
});
it("roundtrips a fixed material identity without interpreting task as material version", () => {
  const path = materialReviewPath({ customerGroupId: 1, visitId: 2, batchId: 3, version: 4 });
  expect(parseMaterialContext(path.slice(path.indexOf("?")))).toEqual({ kind: "review", ref: { customerGroupId: 1, visitId: 2, batchId: 3, version: 4 }, taskId: undefined, resultId: undefined, returnTo: null });
  expect(parseMaterialContext("?customerGroupId=1&visitId=2&action=append")).toEqual({ kind: "append", ref: { customerGroupId: 1, visitId: 2 }, returnTo: null });
});
it("returns to the original visit or a server-derived fallback, never an external or other-group URL", () => {
  const base = { kind: "review" as const, ref: { customerGroupId: 1, visitId: 2, batchId: 3, version: 4 } };
  const visit = { slug: "original-visit", name: "合成客户" };
  const own = "/customers/fixture?groupId=1&view=visits&visit=original-visit";
  expect(materialReturnPath({ ...base, returnTo: own }, visit)).toBe(own);
  for (const returnTo of ["https://external.invalid", "//external.invalid/customers/fixture?groupId=1", "/customers/fixture?groupId=2", "/customers/fixture?groupId=1&visit=wrong", "/customers/\\external.invalid?groupId=1", "/customers/../settings?groupId=1&visit=original-visit", "/customers/fixture?groupId=1&visit=original-visit\n"])
    expect(materialReturnPath({ ...base, returnTo }, visit)).toContain("visit=original-visit");
});
