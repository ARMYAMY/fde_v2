// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import StakeholderCard from "../src/components/customer/StakeholderCard";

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

async function renderCard(stakeholder: Record<string, unknown>) {
  await act(async () => root.render(<StakeholderCard stakeholder={stakeholder} />));
}

function text(testId: string): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).map(node => node.textContent || "");
}

describe("关键人展示卡", () => {
  it("显示手工新增关键人的影响力/态度/关注点/证据", async () => {
    await renderCard({
      role: "采购负责人",
      influence: "high",
      attitude: "积极推动",
      concerns: ["交付周期", "数据安全"],
      evidence_quote: "必须支持私有化部署",
    });

    expect(document.body.textContent).toContain("采购负责人");
    expect(text("stakeholder-influence")).toEqual(["影响力:高"]);
    expect(text("stakeholder-attitude")).toEqual(["态度:积极推动"]);
    expect(text("stakeholder-concern")).toEqual(["交付周期", "数据安全"]);
    expect(text("stakeholder-quote")).toEqual(["“必须支持私有化部署”"]);
  });

  it("兼容 AI 知识包结构：medium-high 影响力与嵌套 evidence.quote", async () => {
    await renderCard({
      role: "CTO",
      influence: "medium-high",
      attitude: "谨慎",
      concerns: ["预算"],
      evidence: { speaker: "发言者 1", quote: "先看效果再决定预算" },
    });

    expect(text("stakeholder-influence")).toEqual(["影响力:medium-high"]);
    expect(text("stakeholder-attitude")).toEqual(["态度:谨慎"]);
    expect(text("stakeholder-concern")).toEqual(["预算"]);
    expect(text("stakeholder-quote")).toEqual(["“先看效果再决定预算”"]);
  });

  it("兼容旧数据：缺失角色/影响力、字符串关注点仍可展示", async () => {
    await renderCard({ concerns: "合规、交付；预算", influence: undefined });

    expect(document.body.textContent).toContain("未命名关键人");
    expect(text("stakeholder-influence")).toEqual(["影响力:未设置"]);
    expect(text("stakeholder-attitude")).toEqual([]);
    expect(text("stakeholder-concern")).toEqual(["合规", "交付", "预算"]);
    expect(text("stakeholder-quote")).toEqual([]);
  });
});
