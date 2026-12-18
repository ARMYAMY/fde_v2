import { expect, it, vi } from "vitest";
import { mkdtemp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createZipPaths } from "../../domain/project/exportZipPaths";
import { acquireZipSlot, packageBytes, prepareZip, streamZip } from "../../api/core/project/projectZip";
import { readZipEntries } from "../../api/lib/minizip";

function entry(path: string, data = Buffer.from("原件")) {
  return { path, size: data.length, read: async () => data };
}

it("confines unsafe and long names and preserves extensions through collisions", () => {
  const paths = createZipPaths();
  const title = "合同".repeat(150);
  const first = paths.library(title, "foo.DOCX", "需求分析");
  const next = paths.library(title, "foo.docx", "需求分析");
  expect(first).toMatch(/^资料\/需求分析\/合同.*\.DOCX$/);
  expect(Buffer.byteLength(first)).toBeLessThan(240);
  expect(next).toMatch(/ \(2\)\.docx$/);
  expect(paths.library("CON", "foo.pdf", "../")).toBe("资料/其他/_CON.pdf");
  expect(paths.risk("a.png")).toBe("风险图片/a.png");
  expect(paths.risk("a (2).png")).toBe("风险图片/a (2).png");
  expect(paths.risk("A.PNG")).toBe("风险图片/A (3).PNG");
  expect(paths.architecture("../a\\b:*.png")).toBe("架构图片/_a_b__.png");
});

it("rejects traversal, duplicates, file count and total size before any reads", () => {
  const file = entry("资料/其他/中文.txt");
  const read = vi.spyOn(file, "read");
  expect(() => packageBytes([file, file])).toThrow(/重复/);
  expect(() => packageBytes([entry("../a")])).toThrow(/路径/);
  expect(() => packageBytes([file], { files: 0, bytes: 1024 })).toThrow(/文件过多/);
  expect(() => packageBytes([file], { files: 1, bytes: 22 })).toThrow(/大小/);
  expect(() => packageBytes([{ ...file, size: 2 ** 32 }])).toThrow(/大小/);
  expect(read).not.toHaveBeenCalled();
});

it("opens no visible archive during generation, verifies before sending and releases the handle", async () => {
  const root = await mkdtemp(join(process.env.FDE_TEST_ROOT!, "zip-"));
  const signal = new AbortController().signal;
  const data = Buffer.alloc(2 ** 20 + 3, 97);
  const archive = await prepareZip([entry("资料/其他/大文件.txt", data)], signal, root);
  expect(await readdir(root)).toEqual([]);
  const verify = vi.fn(async () => {});
  const finish = vi.fn();
  const bytes = Buffer.from(await new Response(streamZip(archive, signal, verify, finish)).arrayBuffer());
  expect(verify).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledWith("sent");
  expect(bytes.length).toBe(archive.size);
  expect(readZipEntries(bytes)[0].data.equals(data)).toBe(true);
  expect(archive.file.fd).toBe(-1);
});

it("aborts generation between entries, cleans up after a read error and permits retry", async () => {
  const root = await mkdtemp(join(process.env.FDE_TEST_ROOT!, "zip-error-"));
  const abort = new AbortController();
  const first = entry("first.txt");
  const next = entry("next.txt");
  const read = vi.spyOn(next, "read");
  await expect(prepareZip([{ ...first, read: async () => {
    abort.abort();
    return first.read();
  } }, next], abort.signal, root)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  const fresh = new AbortController();
  await expect(prepareZip([{ ...first, read: async () => { throw Error("missing"); } }], fresh.signal, root))
    .rejects.toThrow("missing");
  const archive = await prepareZip([first], fresh.signal, root);
  const finish = vi.fn();
  await streamZip(archive, fresh.signal, async () => {}, finish).cancel();
  expect(finish).toHaveBeenCalledWith("cancelled");
  expect(archive.file.fd).toBe(-1);
  expect(await readdir(root)).toEqual([]);
});

it("stops delivery after revocation and drops queued work on disconnect", async () => {
  const signal = new AbortController().signal;
  const archive = await prepareZip([entry("file.txt", Buffer.alloc(2 ** 21))], signal);
  const finish = vi.fn();
  const verify = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("revoked"));
  const reader = streamZip(archive, signal, verify, finish).getReader();
  expect((await reader.read()).done).toBe(false);
  await expect(reader.read()).rejects.toThrow(/中断/);
  expect(archive.file.fd).toBe(-1);
  expect(finish).toHaveBeenCalledWith("failed");
  const release = await acquireZipSlot(1, signal);
  const other = await acquireZipSlot(2, signal);
  const abort = new AbortController();
  const waiting = acquireZipSlot(3, abort.signal);
  abort.abort();
  await expect(waiting).rejects.toThrow();
  const retry = acquireZipSlot(1, signal);
  release();
  (await retry)();
  other();
});
