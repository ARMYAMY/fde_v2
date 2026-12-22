import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseMaterial } from "../../api/application/knowledge-pack/parseMaterial";
import { expect, it, vi } from "vitest";
import { assembleMaterials, materialDigest } from "../../api/application/knowledge-pack/materials";
import { selectedMaterials, type MaterialRow } from "../../src/features/knowledge-pack/selectedMaterials";
import type { OriginalRef } from "@contracts/knowledgeMaterials";

const actor = {id:1,role:"user"};
const a:OriginalRef = {kind:"staged",sourceId:"11111111-1111-4111-8111-111111111111",version:1,
  digest:materialDigest("甲"),archiveOriginal:false};
const b = {...a,sourceId:"22222222-2222-4222-8222-222222222222",digest:materialDigest("乙"),archiveOriginal:true};
function resolve(user:typeof actor,ref:OriginalRef) {
  if (user.id !== actor.id) return null;
  const target = ref.sourceId === a.sourceId ? a : b;
  return {...target,content:target === a ? "甲" : "乙",status:"ready" as const,
    expiresAt:Date.now()+60_000,canArchive:target === b};
}

it("retains order and spans and separates selected originals from quoted text",() => {
  const rows:MaterialRow[] = [b,a].map(ref => ({ref,status:"ready",operationId:ref.sourceId,
    selected:true,canArchive:ref===b,name:"同名.txt"}));
  const failed:MaterialRow = {status:"failed",operationId:"other",selected:true,canArchive:false,name:"失败.txt"};
  expect(selectedMaterials([...rows,failed])).toBeNull();
  const refs = selectedMaterials([...rows,{...failed,selected:false}])!;
  const result = assembleMaterials(actor,refs,"preview",null,resolve);
  expect(result.content).toBe("乙\n\n甲");
  expect(result.originals).toEqual([b]);
  expect(result.spans.map(s => result.content.slice(s.start,s.end))).toEqual(["乙","甲"]);
  expect(assembleMaterials(actor,refs,"adopt",null,resolve)).toEqual(result);
});

it("blocks stale, duplicate, inaccessible and mismatched material without skipping any selection",() => {
  for (const refs of [[a,a],[b,{...a,version:2}],[{...a,archiveOriginal:true}],[{...a,digest:b.digest}]]) {
    expect(() => assembleMaterials(actor,refs,"adopt",null,resolve)).toThrow();
  }
  expect(() => assembleMaterials({...actor,id:2},[a],"analyze",null,resolve)).toThrow();
  expect(() => assembleMaterials(actor,[a],"preview",null,() => ({...resolve(actor,a)!,expiresAt:0}))).toThrow();
  const store = vi.fn(resolve);
  expect(() => assembleMaterials(actor,[{kind:"visit",visitId:1,customerGroupId:2,batchId:3,
    version:1,digest:a.digest}],"preview",{customerGroupId:2,visitId:2},store)).toThrow();
  expect(store).not.toHaveBeenCalled();
});

it("reads the authorized text bytes, rejects replacement and rechecks access before returning",async () => {
  const file = join(process.env.FDE_TEST_ROOT!,"knowledge-material-381.md");
  await writeFile(file,"甲");
  await expect(parseMaterial(actor,a,async()=>file)).resolves.toMatchObject({text:"甲"});
  let count = 0;
  await expect(parseMaterial(actor,a,async()=>++count === 1 ? file : null)).rejects.toThrow("权限");
  await writeFile(file,"乙");
  await expect(parseMaterial(actor,a,async()=>file)).rejects.toThrow("材料已变化");
});
