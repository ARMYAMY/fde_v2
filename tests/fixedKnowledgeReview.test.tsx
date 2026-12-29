// @vitest-environment happy-dom
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { VisitArchive } from "../src/features/knowledge-pack/VisitArchive";
import { FixedReview } from "../src/features/knowledge-pack/FixedReview";

const api = vi.hoisted(()=>({
  availability:vi.fn(), snapshot:vi.fn(),submit:vi.fn(),receipt:vi.fn(),refetch:vi.fn(),prepare:vi.fn(),version:1,
}));
vi.mock("../src/providers/trpc",()=>({
  trpc:{
    useUtils:()=>({client:{customerGroup:{knowledgeSnapshot:{query:api.snapshot}},knowledgePack:{
      availability:{query:api.availability},
      prepareReview:{mutate:api.prepare},adopt:{mutate:api.submit},getReceipt:{query:api.receipt},
    }}}),
    knowledgePack:{getReview:{useQuery:()=>({
      data:{reviewId:"K7",version:api.version,candidates:[{candidateKey:"B",content:"约定复核",
        status:api.version===1?"pending":"reject"}]},
      refetch:api.refetch,
    })}},
  },
}));

beforeEach(()=>{vi.resetAllMocks();api.version=1;});

it.each(["matched","missing","wrong visit"])("checks a lost receipt after a parallel update (%s)",async(mode)=>{
  const host = document.createElement("div");
  const root = createRoot(host);
  const source = {customerGroupId:1,visitId:2,batchId:3,version:4,taskId:5,summaryId:6};
  api.submit.mockRejectedValueOnce(new Error("connection closed"));
  api.receipt.mockImplementationOnce(async({requestId})=>mode==="missing" ? null :
    {requestId,reviewId:"K7",reviewVersion:2,customerGroupId:1,visitId:mode==="matched"?2:9});
  try {
    if (mode==="matched") vi.stubGlobal("crypto",{getRandomValues:crypto.getRandomValues.bind(crypto)});
    root.render(<FixedReview actorId={1} source={source}/>);
    await vi.waitFor(()=>expect(host.querySelector("select")).toBeTruthy());
    expect(api.prepare).not.toHaveBeenCalled();
    const select = host.querySelector("select")!;
    select.value="defer";
    select.dispatchEvent(new Event("change",{bubbles:true}));
    const save = ()=>host.querySelectorAll("button")[1];
    await vi.waitFor(()=>expect(save().disabled).toBe(false));
    save().click();
    await vi.waitFor(()=>expect(save().textContent).toContain("查回执"));
    expect(api.submit).toHaveBeenCalledOnce();
    const sent = api.submit.mock.calls[0][0];
    expect(sent.requestId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
    expect(sent.decisions).toEqual([{candidateKey:"B",decision:"defer"}]);
    api.version=2;
    root.render(<FixedReview actorId={1} source={source}/>);
    await vi.waitFor(()=>expect(host.querySelector("select")).toBeNull());
    save().click();
    if (mode==="matched") await vi.waitFor(()=>expect(api.refetch).toHaveBeenCalledOnce());
    else {
      await vi.waitFor(()=>expect(host.textContent).toContain(mode==="missing"?"未重复提交":"不匹配"));
      expect(api.refetch).not.toHaveBeenCalled();
    }
    expect(api.receipt).toHaveBeenCalledWith({requestId:sent.requestId});
    expect(api.submit).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    root.unmount();
  }
});

it("only offers current facts for explicit confirmation after the shared store is available",async()=>{
  const host=document.createElement("div");
  const root=createRoot(host);
  const change=vi.fn();
  api.availability.mockResolvedValueOnce({snapshot:false,review:true})
    .mockResolvedValueOnce({snapshot:true,review:true});
  api.snapshot.mockResolvedValue({customerGroupId:3,snapshotVersion:"v1",items:[
    {fieldKey:"overview",value:"旧总览"},{fieldKey:"pain",value:"重复痛点"},
  ]});
  try {
    root.render(<VisitArchive groupId={3} disabled={false} change={change}
      data={{customer_summary:"新总览",business_pain_points:[{pain:"重复痛点"}],unknown:"忽略"}}/>);
    await vi.waitFor(()=>expect(host.querySelector("button")).toBeTruthy());
    host.querySelector("button")!.click();
    await vi.waitFor(()=>expect(host.textContent).toContain("尚未启用"));
    expect(api.snapshot).not.toHaveBeenCalled();
    host.querySelector("button")!.click();
    await vi.waitFor(()=>expect(host.textContent).toContain("旧总览"));
    const boxes=host.querySelectorAll("input");
    expect(boxes).toHaveLength(2);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].disabled).toBe(true);
    expect(change).not.toHaveBeenCalled();
    boxes[0].click();
    await vi.waitFor(()=>expect(change).toHaveBeenCalledWith({
      expectedSnapshotVersion:"v1",choices:[{key:"fact-overview-0",value:"新总览"}],
    }));
  } finally {root.unmount();}
});
