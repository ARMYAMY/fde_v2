// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { LibraryRecycleBin } from "../src/features/project/library/LibraryRecycleBin";

const mock = vi.hoisted(() => ({
  preview:vi.fn(), confirm:vi.fn(), purge:vi.fn(), retry:vi.fn(), pending:vi.fn(), list:vi.fn(),
  refresh:vi.fn(), notify:{success:vi.fn(),error:vi.fn(),info:vi.fn()},
}));
vi.mock("@/components/common/AppConfirm", () => ({useConfirm:() => mock.confirm}));
vi.mock("@/components/common/AppNotifications", () => ({useNotify:() => mock.notify}));
vi.mock("@/components/project/fusion/LibraryDocuments", () => ({FileIcon:() => null}));
vi.mock("@/providers/trpc", () => ({
  trpc:{
    useUtils:() => ({libraryRecycle:{purgePending:{invalidate:mock.refresh}}}),
    libraryRecycle:{list:{useQuery:mock.list},purgePending:{useQuery:mock.pending}},
  },
  trpcClient:{libraryRecycle:{purgePreview:{query:mock.preview},purge:{mutate:mock.purge},retryCleanup:{mutate:mock.retry}}},
}));

let host: HTMLDivElement;
let root: Root;
const target = {projectId:3,id:"5",kind:"file",expectedVersion:2} as const;
const entry = {...target,name:"合成资料",version:2,deletedAt:"2026-01-01T00:00:00Z",deletedByName:"操作人"};
beforeEach(() => {
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mock.list.mockReturnValue({data:[entry],isSuccess:true});
  mock.pending.mockReturnValue({data:[]});
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

async function render(sample = false, canPurge = true, userId = 2, projectId = 3) {
  await act(async () => root.render(<LibraryRecycleBin projectId={projectId} userId={userId} sample={sample}
    sampleRows={[{id:"sample",kind:"文件",name:"合成样例",date:entry.deletedAt,operator:"—"}]}
    search="" busy={false} canRestore={() => true} onRestore={() => {}} canPurge={canPurge}
    refresh={mock.refresh}/>));
}
const button = (label:string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
async function click(label:string) {
  expect(button(label)).toBeDefined();
  await act(async () => { button(label)!.click(); });
}

it("keeps blocked history restorable without requesting destructive confirmation", async () => {
  mock.preview.mockResolvedValue({...entry,effect:"blocked",reason:"已有历史引用",confirmationToken:""});
  await render();
  await click("彻底删除");
  expect(mock.preview).toHaveBeenCalledWith(target);
  expect(mock.notify.error).toHaveBeenCalledWith("无法彻底删除","已有历史引用");
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.purge).not.toHaveBeenCalled();
  expect(button("恢复")!.disabled).toBe(false);
});

it("confirms shared-file retention and discards an outdated confirmation after rejection", async () => {
  mock.confirm.mockResolvedValue(true);
  mock.preview.mockResolvedValue({...entry,effect:"keep-shared",confirmationToken:"1".repeat(64)});
  mock.purge.mockRejectedValueOnce(Object.assign(Error("引用已变化，请重新确认"),{data:{code:"CONFLICT"}}));
  await render();
  await click("彻底删除");
  expect(mock.confirm).toHaveBeenCalledWith(expect.objectContaining({details:expect.stringContaining("共享原件将保留")}));
  expect(button("核对原操作结果")).toBeUndefined();
  mock.preview.mockResolvedValue({...entry,effect:"keep-shared",confirmationToken:"2".repeat(64)});
  mock.purge.mockResolvedValue({...entry,cleanup:"retained"});
  await click("彻底删除");
  expect(mock.purge.mock.calls.map(c => c[0].confirmationToken)).toEqual(["1".repeat(64),"2".repeat(64)]);
  expect(mock.purge.mock.calls[0][0].operationId).not.toEqual(mock.purge.mock.calls[1][0].operationId);
  expect(mock.notify.success).toHaveBeenCalledWith("记录已移除，共享原文件已保留",entry.name);
});

it("reads pending physical cleanup from the server and retries only its saved operation", async () => {
  const job = {...entry,operationId:"12a41cb8-bf69-46cd-96c3-ce96a5a7ad5d",cleanup:"pending"};
  mock.list.mockReturnValue({data:[],isSuccess:true});
  mock.pending.mockReturnValue({data:[job]});
  mock.retry.mockResolvedValue({...job,cleanup:"pending"});
  await render();
  expect(host.textContent).toContain("原文件待清理");
  await click("重试清理");
  expect(mock.retry).toHaveBeenCalledWith({projectId:3,kind:"file",id:entry.id,operationId:job.operationId});
  expect(mock.notify.info).toHaveBeenCalledWith("记录已移除，原文件待清理",entry.name);
  expect(mock.notify.success).not.toHaveBeenCalled();
  const failed = {...job,lastAttemptFailed:true};
  mock.pending.mockReturnValue({data:[failed]});
  mock.retry.mockResolvedValue(failed);
  await render();
  expect(host.textContent).toContain("记录已移除，上次原文件清理失败，可重试");
  await click("重试清理");
  expect(mock.notify.error).toHaveBeenCalledWith("记录已移除，上次原文件清理失败，可重试",entry.name);
  mock.retry.mockResolvedValue({...job,cleanup:"cleaned"});
  await click("重试清理");
  expect(mock.notify.success).toHaveBeenCalledWith("记录已移除，原文件已清理",entry.name);
  expect(mock.purge).not.toHaveBeenCalled();
});

it("hides production purge and cleanup for samples and ordinary members", async () => {
  mock.pending.mockReturnValue({data:[{...entry,operationId:"stale"}]});
  for (const [sample, manage] of [[false,false],[true,true]]) {
    await render(sample,manage);
    expect(button("彻底删除")).toBeUndefined();
    expect(button("重试清理")).toBeUndefined();
    expect(mock.pending).toHaveBeenLastCalledWith({projectId:3},{enabled:false,staleTime:0});
  }
});

it("reopens an unconfirmed operation only for its project and authorized original user", async () => {
  mock.preview.mockResolvedValue({...entry,effect:"clean-original",confirmationToken:"b".repeat(64)});
  mock.confirm.mockResolvedValue(true);
  mock.purge.mockRejectedValueOnce(Error("response lost"));
  await render();
  await click("彻底删除");
  const original = mock.purge.mock.calls[0][0];
  expect(button("核对原操作结果")).toBeDefined();

  for (const [canPurge, actor, project] of [[true,6,3],[true,2,4],[false,2,3]] as const) {
    await render(false,canPurge,actor,project);
    expect(button("核对原操作结果")).toBeUndefined();
    expect(mock.purge).toHaveBeenCalledTimes(1);
  }
  await render();
  expect(button("核对原操作结果")).toBeDefined();
  mock.purge.mockResolvedValueOnce({...entry,cleanup:"cleaned"});
  await click("核对原操作结果");
  expect(mock.purge.mock.calls[1][0]).toEqual(original);
  expect(button("核对原操作结果")).toBeUndefined();
});

it("aborts the existing destructive dialog when manage permission is revoked", async () => {
  mock.preview.mockResolvedValue({...entry,effect:"clean-original",confirmationToken:"b".repeat(64)});
  let answer!: (value:boolean) => void;
  mock.confirm.mockImplementation(() => new Promise<boolean>(resolve => { answer = resolve; }));
  await render();
  await click("彻底删除");
  const {signal} = mock.confirm.mock.calls[0][0];
  expect(signal.aborted).toBe(false);
  await render(false,false);
  expect(signal.aborted).toBe(true);
  await act(async () => { answer(true); });
  await render();
  expect(mock.purge).not.toHaveBeenCalled();
  expect(button("核对原操作结果")).toBeUndefined();
});
