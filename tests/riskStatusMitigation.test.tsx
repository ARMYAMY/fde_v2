// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ update: vi.fn(), status: vi.fn(), setData: vi.fn(), fetch: vi.fn() }));
vi.mock("../src/providers/trpc", () => ({ trpc: {
  useUtils: () => ({ projectRisk: { list: { setData: api.setData, fetch: api.fetch } } }),
  projectRisk: {
    update: { useMutation: () => ({ mutateAsync: api.update }) },
    changeStatus: { useMutation: () => ({ mutateAsync: api.status }) },
  },
} }));
import { RiskStatusMitigation } from "../src/features/project/risk/RiskStatusMitigation";

it("shows a legacy status as unresolved, preserves it on measure saves, and explicitly selects open", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let risk = { id: 1, code: "RISK-001", status: "in_progress", mitigation: "原措施", version: 1 };
  api.update.mockImplementation(async (input: { mitigation: string }) => {
    risk = { ...risk, mitigation: input.mitigation, version: risk.version + 1 };
    return { ok: true, risk };
  });
  api.status.mockImplementation(async (input: { status: string }) => {
    risk = { ...risk, status: input.status, version: risk.version + 1 };
    return { ok: true, risk };
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = async () => { await act(async () => root.render(<RiskStatusMitigation projectId={1} risk={risk}
    canManage canEdit refresh={async () => undefined} />)); };
  const click = async (button: Element) => { await act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
  try {
    await render();
    await click(host.querySelector('[aria-label="风险应对 RISK-001"]')!);
    const select = host.querySelector("select")!;
    expect(select.value).toBe("in_progress");
    expect(select.selectedOptions[0].textContent).toBe("状态待核对");
    expect(select.selectedOptions[0].disabled).toBe(true);
    const textarea = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "完整新措施");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click([...host.querySelectorAll("button")].find(button => button.textContent === "保存应对及状态")!);
    expect(api.update).toHaveBeenCalledWith({ riskId: 1, expectedVersion: 1, operationId: expect.any(String), mitigation: "完整新措施" });
    expect(api.status).not.toHaveBeenCalled();
    expect(risk.status).toBe("in_progress");
    await render();
    await click(host.querySelector('[aria-label="编辑风险状态 RISK-001"]')!);
    const status = host.querySelector("select")!;
    expect(status.value).toBe("in_progress");
    await act(async () => { status.value = "open"; status.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(api.status).toHaveBeenCalledWith({ riskId: 1, expectedVersion: 2, operationId: expect.any(String), status: "open" });
    expect(risk).toMatchObject({ status: "open", mitigation: "完整新措施", version: 3 });
  } finally { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); }
});
