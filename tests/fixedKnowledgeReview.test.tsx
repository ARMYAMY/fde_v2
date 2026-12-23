// @vitest-environment happy-dom
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { FixedReview } from "../src/features/knowledge-pack/FixedReview";

const api = vi.hoisted(()=>({
  submit:vi.fn(),receipt:vi.fn(),refetch:vi.fn(),prepare:vi.fn(),version:1,
}));
vi.mock("../src/providers/trpc",()=>({
  trpc:{
    useUtils:()=>({client:{knowledgePack:{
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
    root.unmount();
  }
});
