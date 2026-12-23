// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CustomerKnowledge } from "../src/features/customer/CustomerKnowledge";
import type { KnowledgeSnapshot } from "@contracts/customerKnowledge";

it("fetches on mount and hides cached facts after revoked access on refresh", async () => {
  const load = vi.fn<() => Promise<KnowledgeSnapshot>>().mockResolvedValueOnce({
    customerGroupId:1, snapshotVersion:"v1", items:[{
      fieldKey:"need", itemId:"a", revision:2, value:"订单复核",
      sourceRefs:[{visitId:9,batchId:7,version:2}],
    }],
  }).mockRejectedValueOnce(new Error("forbidden"))
    .mockResolvedValueOnce({customerGroupId:1,snapshotVersion:"v2",items:[]});
  const client = new QueryClient();
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    root.render(<QueryClientProvider client={client}>
      <CustomerKnowledge actorId={2} customerGroupId={1} load={load}/>
    </QueryClientProvider>);
    await vi.waitFor(() => expect(node.textContent).toContain("订单复核"));
    expect(node.textContent).toContain("拜访 #9");
    node.querySelector("button")!.click();
    await vi.waitFor(() => expect(node.querySelector('[role="alert"]')).toBeTruthy());
    expect(node.textContent).not.toContain("订单复核");
    node.querySelector("button")!.click();
    await vi.waitFor(() => expect(node.textContent).toContain("暂无可见"));
    expect(load).toHaveBeenCalledTimes(3);
  } finally {
    root.unmount();
    client.clear();
  }
});
