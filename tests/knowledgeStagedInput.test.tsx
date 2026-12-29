// @vitest-environment happy-dom
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import { StagedInput } from "../src/features/knowledge-pack/StagedInput";

const api=vi.hoisted(()=>({current:vi.fn(),list:vi.fn(),preview:vi.fn(),stage:vi.fn()}));
vi.mock("../src/providers/trpc",()=>({trpc:{useUtils:()=>({client:{knowledgePack:{
  currentDraft:{query:api.current},materials:{
    list:{query:api.list},preview:{mutate:api.preview},stage:{mutate:api.stage},
  },
}}})}}));

it("keeps unavailable uploads closed, restores ordered references and requires a separate original choice",async()=>{
  const host=document.createElement("div"),root=createRoot(host);
  const draftId=crypto.randomUUID(), change=vi.fn(),editing=vi.fn();
  const rows=["甲.txt","乙.txt"].map((name,position)=>({
    name,position,status:"ready",operationId:crypto.randomUUID(),
    ref:{kind:"staged",sourceId:crypto.randomUUID(),version:1,digest:"a".repeat(64),archiveOriginal:false},
  }));
  const button=(name:string)=>Array.from(host.querySelectorAll("button")).find(b=>b.textContent===name)!;
  async function click(name:string) {
    await vi.waitFor(()=>expect(button(name)).toBeTruthy());
    button(name).click();
  }
  api.current.mockResolvedValueOnce(null).mockResolvedValue({draftId,canArchive:true});
  api.list.mockResolvedValue(rows);
  api.preview.mockResolvedValue({content:"乙\n\n甲",contentDigest:"d".repeat(64)});
  try {
    root.render(<StagedInput editing={editing} value={undefined} change={change}/>);
    await click("上传或恢复项目原件");
    await vi.waitFor(()=>expect(host.textContent).toContain("尚未启用"));
    expect(api.list).not.toHaveBeenCalled();
    await click("上传或恢复项目原件");
    await vi.waitFor(()=>expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(4));
    const boxes=host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes[1].disabled).toBe(true);
    boxes[0].click();
    await vi.waitFor(()=>expect(boxes[1].disabled).toBe(false));
    boxes[1].click();
    await vi.waitFor(()=>expect(boxes[1].checked).toBe(true));
    boxes[2].click();
    await vi.waitFor(()=>expect(boxes[3].disabled).toBe(false));
    await click("下移");
    await vi.waitFor(()=>expect(host.querySelector("label input[type=checkbox]")?.parentElement?.textContent).toContain("乙.txt"));
    await click("预览已选材料");
    await vi.waitFor(()=>expect(host.querySelector("pre")?.textContent).toBe("乙\n\n甲"));
    expect(change).not.toHaveBeenCalled();
    await click("确认使用以上材料");
    await vi.waitFor(()=>expect(change).toHaveBeenCalledWith({
      draftId,refs:[rows[1].ref,{...rows[0].ref,archiveOriginal:true}],contentDigest:"d".repeat(64),
    },["乙.txt","甲.txt"],true));
    expect(api.stage).not.toHaveBeenCalled();
  } finally {root.unmount();}
});
