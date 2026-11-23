// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: { data: [] as Array<Record<string, unknown>> },
  create: vi.fn(),
  update: vi.fn(),
  toggleStatus: vi.fn(),
  deleteMilestone: vi.fn(),
  importTemplate: vi.fn(),
}));

vi.mock("@/hooks/useMilestones", () => ({
  useMilestones: () => ({
    listByCustomer: mocks.list,
    create: { mutate: mocks.create, isPending: false },
    update: { mutate: mocks.update, isPending: false },
    toggleStatus: { mutate: mocks.toggleStatus, isPending: false },
    deleteMilestone: { mutate: mocks.deleteMilestone, isPending: false },
    importTemplate: { mutate: mocks.importTemplate, isPending: false },
  }),
}));

import { CustomerMilestones } from "../src/pages/CustomerDetail";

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
  vi.clearAllMocks();
  mocks.list.data = [];
});

async function renderMilestones(props: {
  customerId?: number;
  customerGroupId?: number | null;
  canWrite: boolean;
}) {
  await act(async () => {
    root.render(
      <CustomerMilestones
        customerId={props.customerId ?? 1}
        customerGroupId={props.customerGroupId}
        canWrite={props.canWrite}
      />
    );
  });
}

function button(title: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
}

const groupMilestone = {
  id: 10,
  customerId: 2,
  customerGroupId: 1,
  type: "milestone",
  title: "组级里程碑",
  date: "2026-12-01",
  status: "upcoming",
  note: null,
  canWrite: false,
};

describe("CustomerMilestones 写权限展示", () => {
  it("非组负责人查看组级里程碑时不展示必然 403 的完成/删除按钮", async () => {
    mocks.list.data = [groupMilestone];
    await renderMilestones({ customerGroupId: 1, canWrite: false });

    expect(document.body.textContent).toContain("组级里程碑");
    expect(button("标记为完成")).toBeNull();
    expect(button("删除节点")).toBeNull();
    expect(button("标记为未完成")).toBeNull();
    expect(document.body.textContent).not.toContain("新增节点");
    expect(document.body.textContent).not.toContain("导入 POC 标准流程");
  });

  it("组负责人可按行权限完成、删除并新增节点", async () => {
    mocks.list.data = [{ ...groupMilestone, canWrite: true }];
    await renderMilestones({ customerGroupId: 1, canWrite: true });

    expect(button("标记为完成")).not.toBeNull();
    expect(button("删除节点")).not.toBeNull();
    expect(document.body.textContent).toContain("新增节点");

    await act(async () => button("标记为完成")!.click());
    expect(mocks.toggleStatus).toHaveBeenCalledWith({ id: 10 });

    await act(async () => button("删除节点")!.click());
    expect(mocks.deleteMilestone).toHaveBeenCalledWith({ id: 10 });
  });

  it("已完成行只在可写时显示恢复/删除按钮", async () => {
    mocks.list.data = [{ ...groupMilestone, status: "done", canWrite: false }];
    await renderMilestones({ customerGroupId: 1, canWrite: false });
    expect(button("标记为未完成")).toBeNull();
    expect(button("删除节点")).toBeNull();

    mocks.list.data = [{ ...groupMilestone, status: "done", canWrite: true }];
    await renderMilestones({ customerGroupId: 1, canWrite: true });
    expect(button("标记为未完成")).not.toBeNull();
  });

  it("无客户组的里程碑仍按逐行 canWrite 展示写按钮", async () => {
    mocks.list.data = [{
      ...groupMilestone,
      customerGroupId: null,
      title: "无组里程碑",
      canWrite: true,
    }];
    await renderMilestones({ customerGroupId: null, canWrite: true });

    expect(button("标记为完成")).not.toBeNull();
    expect(button("删除节点")).not.toBeNull();
    expect(document.body.textContent).toContain("新增节点");
  });
});
