// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProfileEditForm from "../src/components/customer/ProfileEditForm";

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

const profile = {
  name: "演示制造企业",
  industry: "电子元器件",
  ai_maturity: "试点",
  core_business: ["元器件采购"],
  key_constraints: ["数据安全"],
  size: "1000人",
  location: "上海",
  regions: "华东",
  current_tools: ["ERP"],
  known_projects: ["智能询价"],
};

const aiStakeholder = {
  role: "CTO",
  speaker: "发言者 1",
  influence: "medium-high",
  attitude: "谨慎",
  concerns: ["预算", "交付周期"],
  evidence: { speaker: "发言者 1", quote: "先看效果再决定预算" },
};

function buttonByText(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(node => node.textContent?.includes(text));
  if (!found) throw new Error(`button not found: ${text}`);
  return found as HTMLButtonElement;
}

function stakeCards(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="stakeholder-card"]'));
}

function field(card: HTMLElement, placeholder: string): HTMLInputElement {
  const input = card.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
  if (!input) throw new Error(`input not found: ${placeholder}`);
  return input;
}

function influenceSelect(card: HTMLElement): HTMLSelectElement {
  const select = card.querySelector("select");
  if (!select) throw new Error("influence select not found");
  return select;
}

function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function choose(element: HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function pressEnter(element: HTMLElement) {
  element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}

async function renderForm(stakeholders: Array<Record<string, unknown>> = []) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  await act(async () => root.render(
    <ProfileEditForm
      profile={profile}
      stakeholders={stakeholders as never}
      onSave={onSave}
      onCancel={onCancel}
    />,
  ));
  return { onSave, onCancel };
}

describe("画像与团队-关键人标签", () => {
  it("手动新增关键人可填写影响力/态度/关注点并随保存提交", async () => {
    const { onSave } = await renderForm();
    await act(async () => buttonByText("添加关键人").click());

    const cards = stakeCards();
    const manual = cards[cards.length - 1];
    await act(async () => typeInto(field(manual, "如：CTO"), "采购负责人"));
    await act(async () => choose(influenceSelect(manual), "high"));
    await act(async () => typeInto(field(manual, "积极推动/谨慎/观望"), "积极推动"));
    await act(async () => typeInto(field(manual, "添加关注点"), "交付周期"));
    await act(async () => pressEnter(field(manual, "添加关注点")));
    await act(async () => typeInto(field(manual, "添加关注点"), "数据安全"));
    await act(async () => pressEnter(field(manual, "添加关注点")));
    await act(async () => buttonByText("保存").click());

    expect(onSave).toHaveBeenCalledTimes(1);
    const [, saved] = onSave.mock.calls[0];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      role: "采购负责人",
      influence: "high",
      attitude: "积极推动",
      concerns: ["交付周期", "数据安全"],
    });
  });

  it("未按回车确认的关注点文本在点击保存时也不会丢失", async () => {
    const { onSave } = await renderForm();
    await act(async () => buttonByText("添加关键人").click());

    const cards = stakeCards();
    const manual = cards[cards.length - 1];
    await act(async () => typeInto(field(manual, "如：CTO"), "业务负责人"));
    await act(async () => typeInto(field(manual, "添加关注点"), "合规要求"));
    await act(async () => buttonByText("保存").click());

    const [, saved] = onSave.mock.calls[0];
    expect(saved[0].concerns).toEqual(["合规要求"]);
  });

  it("只填标签、未填角色的手动关键人不会被保存过滤器丢弃", async () => {
    const { onSave } = await renderForm();
    await act(async () => buttonByText("添加关键人").click());

    const cards = stakeCards();
    const manual = cards[cards.length - 1];
    await act(async () => typeInto(field(manual, "积极推动/谨慎/观望"), "观望"));
    await act(async () => typeInto(field(manual, "添加关注点"), "决策链不清晰"));
    await act(async () => pressEnter(field(manual, "添加关注点")));
    await act(async () => buttonByText("保存").click());

    const [, saved] = onSave.mock.calls[0];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      role: "",
      attitude: "观望",
      concerns: ["决策链不清晰"],
    });
  });

  it("编辑既有 AI 关键人时保留嵌套 evidence 并更新三类标签", async () => {
    const { onSave } = await renderForm([aiStakeholder]);
    const card = stakeCards()[0];

    expect(influenceSelect(card).value).toBe("medium-high");
    expect(card.querySelector('option[value="medium-high"]')).not.toBeNull();

    await act(async () => choose(influenceSelect(card), "high"));
    await act(async () => typeInto(field(card, "积极推动/谨慎/观望"), "谨慎推进"));
    await act(async () => typeInto(field(card, "添加关注点"), "售后服务"));
    await act(async () => pressEnter(field(card, "添加关注点")));
    await act(async () => buttonByText("保存").click());

    const [, saved] = onSave.mock.calls[0];
    expect(saved[0]).toMatchObject({
      role: "CTO",
      speaker: "发言者 1",
      influence: "high",
      attitude: "谨慎推进",
      concerns: ["预算", "交付周期", "售后服务"],
      evidence: { quote: "先看效果再决定预算" },
      evidence_quote: "先看效果再决定预算",
    });
  });

  it("兼容缺失字段与旧版字符串关注点，保存时不崩溃并能规范化", async () => {
    const { onSave } = await renderForm([
      { role: undefined, concerns: "合规、交付；预算" },
    ]);
    const card = stakeCards()[0];

    expect(field(card, "如：CTO").value).toBe("");
    await act(async () => buttonByText("保存").click());

    const [, saved] = onSave.mock.calls[0];
    expect(saved[0]).toMatchObject({
      role: "",
      influence: "medium",
      attitude: "",
      concerns: ["合规", "交付", "预算"],
    });
  });
});
