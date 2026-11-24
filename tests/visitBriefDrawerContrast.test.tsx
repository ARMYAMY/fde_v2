// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  invalidate: vi.fn(),
  generate: vi.fn(),
  saveNotes: vi.fn(),
  latest: {
    found: true,
    id: 9,
    notes: "已有备注",
    brief: {
      snapshot: "客户正在评估二期范围",
      keyPeople: [],
      openItems: [],
      risks: [],
      suggestions: [],
      commitmentCounts: null,
    },
  } as Record<string, unknown>,
}));

vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ visitBrief: { latest: { invalidate: api.invalidate } } }),
    visitBrief: {
      latest: { useQuery: () => ({ data: api.latest, isLoading: false }) },
      generate: { useMutation: () => ({ isPending: false, mutateAsync: api.generate }) },
      saveNotes: { useMutation: () => ({ isPending: false, mutate: api.saveNotes }) },
    },
    visitAnalysis: { status: { useQuery: () => ({ data: undefined }) } },
  },
}));

import VisitBriefDrawer from "../src/components/VisitBriefDrawer";
import { AppProviders } from "./support/AppProviders";

let host: HTMLDivElement;
let root: Root;

function button(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find((candidate) =>
    (candidate.textContent ?? "").trim() === text,
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("拜访简报抽屉在白底深色容器下的文字对比度", () => {
  it("抽屉使用显式深色前景，导出/保存备注按钮和备注输入框不再继承外层白色文字", async () => {
    await act(async () => {
      root.render(
        <div className="bg-[#18181b] text-white">
          <AppProviders>
            <VisitBriefDrawer customerGroupId={1} customerName="测试客户" canWrite />
          </AppProviders>
        </div>,
      );
    });

    await click(button("拜访简报"));

    const panel = host.querySelector(".max-w-lg");
    expect(panel).not.toBeNull();
    expect(panel!.className).toContain("text-[#18181b]");

    for (const label of ["导出", "保存备注"]) {
      const target = button(label);
      expect(target.className).not.toContain("text-white");
      expect(target.className).toContain("text-[#18181b]");
    }

    const notes = host.querySelector("textarea");
    expect(notes).not.toBeNull();
    expect(notes!.className).toContain("text-[#18181b]");
    expect(notes!.className).toContain("placeholder:text-[#a1a1aa]");
  });
});
