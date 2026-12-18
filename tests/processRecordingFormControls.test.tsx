// @vitest-environment happy-dom
/**
 * #52 客户信息区 3 个原生 select 统一到与 Input 相同的 h-9 尺寸体系。
 * 只校验渲染出的控件类，不涉及业务请求。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  processTranscript: vi.fn(),
  transcribeAudio: vi.fn(),
  createFromPack: vi.fn(async () => ({ analysisTaskId: null })),
  invalidate: vi.fn(),
}));

vi.mock("react-router", () => ({
  useLocation: () => ({ state: null }),
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => <a href={to} {...rest}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn(async () => ({ value: "" })) } }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, username: "tester", role: "member" } }) }));
vi.mock("../src/hooks/useAiServiceStatus", () => ({
  useAiServiceStatus: () => ({ available: true, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../src/lib/senseaudio", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/lib/senseaudio")>();
  return { ...actual, transcribeAudio: api.transcribeAudio, processTranscript: api.processTranscript };
});
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ customer: { list: { invalidate: api.invalidate } } }),
    customerGroup: { directory: { useQuery: () => ({ data: [], isLoading: false, error: null }) } },
    customer: { createFromPack: { useMutation: () => ({ mutateAsync: api.createFromPack, isPending: false }) } },
  },
}));

import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe("#52 客户信息表单尺寸统一", () => {
  it("客户名称、客户行业、拜访次数 3 个 select 与 Input 同为 h-9 体系", async () => {
    await act(async () => {
      root.render(<AppProviders><ProcessRecording /></AppProviders>);
    });

    const selects = Array.from(host.querySelectorAll("select"));
    expect(selects).toHaveLength(3);

    const requiredTokens = [
      "h-9", "w-full", "rounded-md", "border-[#e4e4e7]", "bg-white",
      "px-3", "text-sm", "text-[#18181b]", "shadow-xs",
      "focus:outline-none", "focus:ring-2", "focus:ring-[#ed1c24]",
    ];
    for (const select of selects) {
      for (const token of requiredTokens) expect(select.className).toContain(token);
      // 旧尺寸（py-2/rounded-lg）已移除，避免比输入框矮。
      expect(select.className).not.toContain("py-2");
      expect(select.className).not.toContain("rounded-lg");
    }
    expect(new Set(selects.map(select => select.className)).size).toBe(1);

    const nameInput = host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement;
    expect(nameInput.className).toContain("h-9");
    expect(nameInput.className).toContain("rounded-md");
    expect(nameInput.className).toContain("px-3");
  });
});
