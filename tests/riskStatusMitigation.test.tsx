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
import { RiskTabEditors, useRiskTabLeave } from "../src/features/project/risk/useRiskTabLeave";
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

async function withEditor(check: (host: HTMLDivElement, field: HTMLTextAreaElement, outside: HTMLButtonElement) => Promise<void>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const outside = document.createElement("button");
  document.body.append(host, outside);
  const root = createRoot(host);
  const risk = { id: 8, code: "RISK-008", status: "open", mitigation: "原措施", version: 4 };
  api.update.mockImplementation(async ({ mitigation }: { mitigation: string }) => ({ risk: { ...risk, mitigation, version: 5 } }));
  try {
    await act(async () => root.render(<RiskStatusMitigation projectId={1} risk={risk}
      canManage canEdit refresh={async () => undefined} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="风险应对 RISK-008"]')!.click());
    await check(host, host.querySelector("textarea")!, outside);
  } finally {
    await act(async () => root.unmount());
    outside.click();
    host.remove(); outside.remove(); vi.clearAllMocks();
  }
}

async function typeMeasure(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("leaves on an outside click without a focus transition, but keeps both cells inside", async () => {
  await withEditor(async (host, field, outside) => {
    expect(document.activeElement).toBe(field);
    await act(async () => host.querySelector("select")!.focus());
    expect(host.textContent).not.toMatch(/未保存草稿|上次核对|\/5000 字/);
    await act(async () => host.querySelector<HTMLElement>('[data-field="应对"]')!.click());
    expect(host.querySelector("textarea")).toBe(field);
    await act(async () => outside.click());
    expect(host.querySelector("textarea")).toBeNull();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.status).not.toHaveBeenCalled();
  });
});

it("keeps IME confirmation and Shift+Enter separate from keyboard focus leaving the editor", async () => {
  await withEditor(async (host, field, outside) => {
    await typeMeasure(field, "合成草稿");
    await act(async () => {
      field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", isComposing: true }));
      field.dispatchEvent(new Event("compositionend", { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", shiftKey: true }));
    });
    expect(api.update).not.toHaveBeenCalled();
    await typeMeasure(field, "合成草稿\n下一行");
    await act(async () => outside.focus());
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.update.mock.calls[0][0]).toEqual({ riskId: 8, expectedVersion: 4,
      operationId: expect.any(String), mitigation: "合成草稿\n下一行" });
    expect(host.querySelector("textarea")).toBeNull();
  });
});

it("uses the shorter note limit only for a combined status and measure change", async () => {
  await withEditor(async (host, field) => {
    await typeMeasure(field, "字".repeat(1001));
    expect(host.textContent).not.toContain("字，已超限");
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = "mitigating";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).toContain("1001/1000 字，已超限");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("最多 1000 字");
    await typeMeasure(field, "字".repeat(900));
    expect(host.textContent).toContain("900/1000 字");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(api.status).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
  });
});

it("preserves rejected input and only retries after correction; a lost response requires explicit replay", async () => {
  await withEditor(async (host, field, outside) => {
    await typeMeasure(field, "字".repeat(5001));
    await act(async () => outside.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("5000");
    expect(field.value).toHaveLength(5001);
    expect(api.update).not.toHaveBeenCalled();
    api.update.mockRejectedValueOnce(Object.assign(new Error("保存被拒绝"), { data: { code: "BAD_REQUEST" } }));
    await typeMeasure(field, "需要修正");
    await act(async () => outside.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存被拒绝");
    expect(field.value).toBe("需要修正");
    await act(async () => outside.click());
    expect(api.update).toHaveBeenCalledTimes(1);
    api.update.mockRejectedValueOnce(new Error("response lost"));
    await typeMeasure(field, "修正后");
    await act(async () => outside.click());
    await act(async () => outside.click());
    expect(api.update).toHaveBeenCalledTimes(2);
    expect(field.value).toBe("修正后");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("待确认");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-field="应对"] button')!.click());
    expect(api.update).toHaveBeenCalledTimes(3);
    expect(api.update.mock.calls[2][0]).toEqual(api.update.mock.calls[1][0]);
    expect(host.querySelector("textarea")).toBeNull();
  });
});

it("keeps the draft on conflict and never submits the stale status when saving a reconciled measure", async () => {
  await withEditor(async (host, field, outside) => {
    await typeMeasure(field, "自己的措施");
    api.update.mockRejectedValueOnce(Object.assign(new Error("版本冲突"), { data: { code: "CONFLICT" } }));
    await act(async () => outside.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("版本冲突");
    expect(field.value).toBe("自己的措施");
    api.fetch.mockResolvedValueOnce([{ id: 8, status: "mitigating", version: 7, mitigation: "新的措施" }]);
    const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
    await act(async () => button("重新核对").click());
    await act(async () => outside.click());
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(host.querySelector("select")!.value).toBe("mitigating");
    api.update.mockResolvedValueOnce({ risk: { id: 8, status: "mitigating", version: 8, mitigation: "自己的措施" } });
    await act(async () => button("保存应对及状态").click());
    expect(api.status).not.toHaveBeenCalled();
    expect(api.update.mock.calls[1][0]).toMatchObject({ expectedVersion: 7, mitigation: "自己的措施" });
  });
});

it("shares an in-flight save between tab requests and invalidates navigation if another editor opens", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn();
  const risk = { id: 8, code: "RISK-008", status: "open", mitigation: "原措施", version: 4 };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  api.update.mockImplementationOnce(async () => {
    await gate;
    return { risk: { ...risk, version: 5, mitigation: "新措施" } };
  });
  function Project() {
    const { editors, leave } = useRiskTabLeave(true);
    return <RiskTabEditors.Provider value={editors}>
      {["overview", "requirements"].map(tab => <button key={tab} data-tab={tab}
        onMouseDown={() => void leave(() => navigate(tab))}>{tab}</button>)}
      {[risk, { ...risk, id: 9, code: "RISK-009" }].map(item =>
        <RiskStatusMitigation key={item.id} projectId={1} risk={item} canManage canEdit refresh={async () => undefined} />)}
    </RiskTabEditors.Provider>;
  }
  const down = async (tab: string) => {
    await act(async () => {
      host.querySelector('[data-tab="' + tab + '"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(<Project />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="风险应对 RISK-008"]')!.click());
    await typeMeasure(host.querySelector("textarea")!, "新措施");
    await down("overview");
    await down("requirements");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="风险应对 RISK-009"]')!.click());
    await act(async () => release());
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")?.getAttribute("aria-label")).toBe("风险应对 RISK-009");
    await down("requirements");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("requirements");
    expect(api.update).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await act(async () => root.unmount());
    host.remove(); vi.clearAllMocks();
  }
});
