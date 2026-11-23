// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 成员管理「添加成员」入口回归：
 * - 仅管理员可见入口，普通成员不可见；
 * - 弹窗必须给出 Keycloak 侧建号引导与映射责任说明；
 * - 默认提交普通成员 + 零业务授权（最小权限），并带上 Keycloak 确认标记；
 * - 服务端拒绝时在弹窗内展示可读错误。
 */
const api = vi.hoisted(() => ({
  role: "admin" as "admin" | "user",
  lastCreate: null as Record<string, unknown> | null,
  createError: null as { message: string } | null,
  invalidate: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("../src/providers/trpc", () => {
  const query = () => ({ data: [], isLoading: false, isFetching: false, error: null, refetch: api.refetch });
  const mutation = () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() });
  return {
    trpc: {
      useUtils: () => ({
        userAdmin: {
          pendingList: { invalidate: api.invalidate },
          pendingCount: { invalidate: api.invalidate },
          list: { invalidate: api.invalidate },
          grants: { invalidate: api.invalidate },
        },
      }),
      userAdmin: {
        pendingList: { useQuery: query },
        list: { useQuery: query },
        grants: { useQuery: query },
        setRealName: { useMutation: mutation },
        approve: { useMutation: mutation },
        reject: { useMutation: mutation },
        disable: { useMutation: mutation },
        enable: { useMutation: mutation },
        setRole: { useMutation: mutation },
        resetPassword: { useMutation: mutation },
        grantPermission: { useMutation: mutation },
        revokePermission: { useMutation: mutation },
        createMember: {
          useMutation: (options?: {
            onSuccess?: (data: Record<string, unknown>) => void;
            onError?: (error: { message: string }) => void;
          }) => ({
            isPending: false,
            mutate: (input: Record<string, unknown>) => {
              api.lastCreate = input;
              if (api.createError) {
                options?.onError?.(api.createError);
                return;
              }
              options?.onSuccess?.({
                id: 2,
                username: input.username,
                displayName: input.displayName ?? input.username,
                role: input.role ?? "user",
                status: "approved",
                source: "keycloak",
                grantedPermissions: input.permissions ?? [],
                hasLocalPassword: Boolean(input.initialPassword),
              });
            },
            mutateAsync: vi.fn(),
          }),
        },
      },
    },
  };
});

vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, username: "admin-self", displayName: "管理员", role: api.role },
    isAdmin: api.role === "admin",
  }),
}));

import UserAdmin from "../src/pages/UserAdmin";
import { AppProviders } from "./support/AppProviders";

let host: HTMLDivElement;
let root: Root;

function installDomPolyfills() {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
}

function findButton(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find(button => button.textContent?.trim() === text);
}

function setInputValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function checkboxByLabel(text: string): HTMLElement | null {
  const label = Array.from(document.querySelectorAll("label")).find(item => item.textContent?.includes(text));
  return label?.querySelector('[role="checkbox"]') as HTMLElement | null;
}

async function renderPage() {
  await act(async () => {
    root.render(<AppProviders><UserAdmin /></AppProviders>);
  });
}

async function openAddDialog() {
  const entry = findButton("添加成员");
  expect(entry).toBeTruthy();
  await act(async () => entry!.click());
  expect(document.body.textContent).toContain("第一步：在 Keycloak 创建用户");
}

async function fillMinimalMember() {
  const username = document.querySelector("#add-member-username") as HTMLInputElement | null;
  expect(username).toBeTruthy();
  await act(async () => setInputValue(username!, "fde-integration"));
  const confirm = checkboxByLabel("我已在 Keycloak 中确认该用户名存在");
  expect(confirm).toBeTruthy();
  await act(async () => confirm!.click());
}

beforeEach(() => {
  installDomPolyfills();
  api.role = "admin";
  api.lastCreate = null;
  api.createError = null;
  vi.clearAllMocks();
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

describe("成员管理「添加成员」入口", () => {
  it("管理员可见入口，弹窗给出 Keycloak 建号引导与映射责任说明", async () => {
    await renderPage();
    expect(findButton("添加成员")).toBeTruthy();

    await openAddDialog();
    expect(document.body.textContent).toContain("Users → Add user");
    expect(document.body.textContent).toContain("本系统未配置 Keycloak Admin API");
    expect(document.body.textContent).toContain("外部对接账号（如 FDE Integration）");
    expect(document.body.textContent).toContain("本系统不会代建 Keycloak 账号");
    expect(document.querySelector("#add-member-username")).toBeTruthy();
    expect(document.querySelector("#add-member-password")).toBeTruthy();
  });

  it("普通成员看不到添加成员入口", async () => {
    api.role = "user";
    await renderPage();
    expect(findButton("添加成员")).toBeFalsy();
    expect(document.body.textContent).toContain("成员列表");
  });

  it("默认提交普通成员与零业务授权，并携带 Keycloak 确认标记", async () => {
    await renderPage();
    await openAddDialog();
    await fillMinimalMember();

    const submit = findButton("确认添加");
    expect(submit).toBeTruthy();
    expect(submit!.disabled).toBe(false);
    await act(async () => submit!.click());

    expect(api.lastCreate).toMatchObject({
      username: "fde-integration",
      role: "user",
      permissions: [],
    });
    expect(api.lastCreate?.initialPassword).toBeUndefined();
    expect(api.invalidate).toHaveBeenCalled();
  });

  it("未确认 Keycloak 存在或用户名过短时禁止提交", async () => {
    await renderPage();
    await openAddDialog();
    const submit = findButton("确认添加");
    expect(submit!.disabled).toBe(true);

    const username = document.querySelector("#add-member-username") as HTMLInputElement;
    await act(async () => setInputValue(username, "f"));
    const confirm = checkboxByLabel("我已在 Keycloak 中确认该用户名存在");
    await act(async () => confirm!.click());
    expect(findButton("确认添加")!.disabled).toBe(true);

    await act(async () => setInputValue(username, "valid-user"));
    expect(findButton("确认添加")!.disabled).toBe(false);
  });

  it("管理员角色隐藏业务授权并强制要求初始密码", async () => {
    await renderPage();
    await openAddDialog();
    const role = document.querySelector("#add-member-role") as HTMLSelectElement;
    await act(async () => {
      role.value = "admin";
      role.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("管理员默认拥有全部业务权限，无需单独授权");
    expect(document.querySelector("#add-member-password")?.getAttribute("placeholder")).toBe("管理员必须可登录");

    const username = document.querySelector("#add-member-username") as HTMLInputElement;
    await act(async () => setInputValue(username, "second-admin"));
    const confirm = checkboxByLabel("我已在 Keycloak 中确认该用户名存在");
    await act(async () => confirm!.click());
    expect(findButton("确认添加")!.disabled).toBe(true);

    const password = document.querySelector("#add-member-password") as HTMLInputElement;
    await act(async () => setInputValue(password, "Admin-Release-2026!"));
    expect(findButton("确认添加")!.disabled).toBe(false);
  });

  it("把复制步骤按钮绑定到 Keycloak 引导文案", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    await renderPage();
    await openAddDialog();
    const copy = findButton("复制步骤");
    expect(copy).toBeTruthy();
    await act(async () => copy!.click());

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = String(writeText.mock.calls[0]?.[0] ?? "");
    expect(copied).toContain("Users → Add user");
    expect(copied).toContain("用户名必须与 Keycloak Username 完全一致");
    expect(findButton("已复制")).toBeTruthy();
  });

  it("服务端拒绝时在弹窗内展示错误并保持可修改", async () => {
    api.createError = { message: "用户名「fde-integration」已存在，请先在列表中确认是否已添加" };
    await renderPage();
    await openAddDialog();
    await fillMinimalMember();
    await act(async () => findButton("确认添加")!.click());

    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("已存在");
    expect(document.querySelector("#add-member-username")).toBeTruthy();
  });
});
