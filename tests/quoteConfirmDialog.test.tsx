// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteConfirmDialog } from "../src/components/quote/QuoteConfirmDialog";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("统一确认弹窗（替代原生 confirm）", () => {
  it("展示标题与说明，确定/取消分别回调", async () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    await act(async () => root.render(
      <QuoteConfirmDialog
        open
        onOpenChange={onOpenChange}
        tone="danger"
        title="放弃本次修改？"
        description="有未保存的修改，关闭后本次编辑将丢失。"
        confirmLabel="确定关闭"
        cancelLabel="继续编辑"
        onConfirm={onConfirm}
      />,
    ));
    expect(document.body.textContent).toContain("放弃本次修改？");
    expect(document.body.textContent).toContain("有未保存的修改，关闭后本次编辑将丢失。");
    const buttons = Array.from(document.querySelectorAll("button"));
    const confirm = buttons.find(candidate => candidate.textContent?.trim() === "确定关闭");
    const cancel = buttons.find(candidate => candidate.textContent?.trim() === "继续编辑");
    expect(confirm).toBeTruthy();
    expect(cancel).toBeTruthy();
    await act(async () => confirm!.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => cancel!.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
