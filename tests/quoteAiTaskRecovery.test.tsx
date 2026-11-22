// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoteAiTaskKind } from "../contracts/quoteAiTask";
const api = vi.hoisted(() => ({ model: vi.fn(), applied: vi.fn(), partial: vi.fn(), tasks: null as unknown }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 9 } }) }));
vi.mock("../src/providers/trpc", async () => {
  const { quoteAiTaskMock } = await import("./helpers/quoteAiTaskMock");
  const tasks = quoteAiTaskMock(Object.fromEntries(["optimize", "copilot", "advice", "rewrite", "contractReview", "recognize", "parseRequirement", "draft"].map(kind => [kind, api.model])), true);
  api.tasks = tasks;
  return { trpc: { useUtils: () => ({ client: { quote: { aiTasks: tasks } } }) } };
});
import { useQuoteAiTask } from "../src/hooks/useQuoteAiTask";
import { EstimatorPanel } from "../src/components/quote/EstimatorPanel";
import { ConfirmProvider } from "../src/components/common/AppConfirm";
let root: Root, host: HTMLDivElement;
function Probe({ kind, current = "same" }: { kind: QuoteAiTaskKind; current?: string }) {
  const task = useQuoteAiTask(kind, { accept: input => (input as unknown as { text: string }).text === current, onSuccess: api.applied, onPartial: api.partial });
  return <div><button onClick={() => task.mutate({ text: current } as never)}>run</button><button onClick={() => void task.cancel()}>cancel</button><p>{task.status}</p><pre>{JSON.stringify(task.data)}</pre><pre>{JSON.stringify(task.partial)}</pre><p>{task.progressText}</p></div>;
}
async function render(node: ReactNode) { await act(async () => root.render(<ConfirmProvider>{node}</ConfirmProvider>)); }
async function click(label: string) { await act(async () => { Array.from(host.querySelectorAll("button")).find(button => button.textContent === label)!.click(); }); }
async function settle(check: () => void) { await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); check(); }, { timeout: 4000 }); }
async function remount(node: ReactNode) { await act(async () => root.unmount()); root = createRoot(host); await render(node); }
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessionStorage.clear();
  (api.tasks as { clear: () => void }).clear();
  api.model.mockReset(); api.applied.mockReset(); api.partial.mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
describe("every contract/quote AI entry survives remount", () => {
  it("restores partial checks and streaming text while pending, and hides both after input changes", async () => {
    let finish!: (value: unknown) => void;
    api.model.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await render(<Probe kind="contractReview" />); await click("run");
    (api.tasks as { updateLast: (patch: unknown) => void }).updateLast({ partial: { sections: { conclusion: "规则已检查" } }, progressText: "逐步生成的建议", stage: "AI 正在审查" });
    await settle(() => expect(host.textContent).toContain("逐步生成的建议"));
    expect(api.applied).not.toHaveBeenCalled();
    await remount(<Probe kind="contractReview" />);
    await settle(() => expect(host.textContent).toContain("规则已检查"));
    expect(api.model).toHaveBeenCalledTimes(1);
    api.partial.mockClear();
    await remount(<Probe kind="contractReview" current="changed" />);
    await settle(() => expect(host.textContent).toContain("输入已变化"));
    expect(host.textContent).not.toContain("逐步生成的建议");
    expect(host.textContent).not.toContain("规则已检查");
    expect(api.partial).not.toHaveBeenCalled();
    finish({ sections: { conclusion: "最终建议" } });
    await settle(() => expect(host.textContent).toContain("输入或版本已变化"));
    expect(api.applied).not.toHaveBeenCalled();
  });
  it("preserves manually adjusted legacy estimate parameters on refresh", async () => {
    await render(<EstimatorPanel onApplyPhases={vi.fn()} />);
    const select = host.querySelector("select")!;
    await act(async () => { select.value = "fullstack"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await remount(<EstimatorPanel onApplyPhases={vi.fn()} />);
    expect(host.querySelector("select")!.value).toBe("fullstack");
  });
  it.each(["contractReview", "optimize", "copilot", "advice", "rewrite", "parseRequirement", "draft"] as const)("%s restores pending/completed work without calling the model again", async kind => {
    let finish!: (value: unknown) => void;
    api.model.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await render(<Probe kind={kind} />); await click("run");
    await settle(() => expect(api.model).toHaveBeenCalledTimes(1));
    await act(async () => root.unmount());
    finish({ recovered: kind });
    root = createRoot(host); await render(<Probe kind={kind} />);
    await settle(() => expect(host.textContent).toContain(`"recovered":"${kind}"`));
    expect(api.model).toHaveBeenCalledTimes(1);
    expect(api.applied).toHaveBeenCalledWith({ recovered: kind }, { text: "same" }, true);
    await remount(<Probe kind={kind} />);
    await settle(() => expect(host.textContent).toContain(`"recovered":"${kind}"`));
    expect(api.model).toHaveBeenCalledTimes(1);
  });
  it("retains old results but never applies them to changed text/versions", async () => {
    api.model.mockResolvedValue({ suggestion: "old" });
    await render(<Probe kind="rewrite" />); await click("run");
    await settle(() => expect(api.applied).toHaveBeenCalledTimes(1));
    api.applied.mockClear();
    await remount(<Probe kind="rewrite" current="new" />);
    await settle(() => expect(host.textContent).toContain("输入或版本已变化"));
    expect(api.applied).not.toHaveBeenCalled();
    expect(host.textContent).toContain('"suggestion":"old"');
  });
});
