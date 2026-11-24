// @vitest-environment happy-dom
/**
 * #44 直连 /staff 的守卫回归：非管理员即使手输地址也被重定向到工作台，
 * 不能只依赖导航入口隐藏。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ isAdmin: false }));

vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: auth.isAdmin }),
}));
vi.mock("react-router", () => ({
  Navigate: ({ to, replace }: { to: string; replace?: boolean }) => (
    <div data-testid="navigate" data-to={to} data-replace={String(replace)} />
  ),
}));

import { AdminRoute } from "../src/components/auth/AdminRoute";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("#44 AdminRoute 路由守卫", () => {
  it("普通成员访问受保护页面时跳转 /dashboard", () => {
    auth.isAdmin = false;
    act(() => root.render(<AdminRoute><div data-testid="protected">人员资源库</div></AdminRoute>));
    const redirect = container.querySelector('[data-testid="navigate"]');
    expect(redirect?.getAttribute("data-to")).toBe("/dashboard");
    expect(redirect?.getAttribute("data-replace")).toBe("true");
    expect(container.querySelector('[data-testid="protected"]')).toBeNull();
  });

  it("管理员正常渲染页面内容", () => {
    auth.isAdmin = true;
    act(() => root.render(<AdminRoute><div data-testid="protected">人员资源库</div></AdminRoute>));
    expect(container.querySelector('[data-testid="protected"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="navigate"]')).toBeNull();
  });
});
