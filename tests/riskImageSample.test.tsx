// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
vi.mock("../src/components/project/fusion/demo/enabled", async importOriginal => ({
  ...await importOriginal<typeof import("../src/components/project/fusion/demo/enabled")>(),
  isBrowserProject: () => true,
}));
import { RiskImages } from "../src/components/project/fusion/RiskImages";

it("the isolated sample shows a read-only explanation without mounting server uploads", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const fetch = vi.spyOn(globalThis, "fetch");
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    // No auth/query providers: mounting the server component here would fail as well as issue requests.
    act(() => root.render(<RiskImages projectId={1210001} riskId={1} editable />));
    expect(container.textContent).toContain("样例项目仅展示本地图片");
    expect(container.querySelector("input[type=file]")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); fetch.mockRestore(); }
});
