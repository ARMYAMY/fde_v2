import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { libraryExtensions, libraryFileLimit } from "../../contracts/libraryUpload";
import {
  maxBytes, saveOriginal, validFileName, type SaveOptions,
} from "../../scripts/project-mcp-download/save.mjs";

const data = Buffer.from("合成文件 #402\r\n\u0000");
const grant = {
  fileName: "项目 (1) #50% & 资料.TxT",
  fileSize: data.length,
  sha256: createHash("sha256").update(data).digest("hex"),
};
const fixture = () => mkdtemp(join(process.env.FDE_TEST_ROOT!, "mcp-save-"));

function save(directory: string, overrides: Partial<SaveOptions> = {}) {
  return saveOriginal({
    directory, grant,
    body: new Response(data).body!,
    signal: new AbortController().signal,
    onConflict: async () => "cancel",
    ...overrides,
  });
}

it("preserves the original bytes and extension for every supported library format", async () => {
  const root = await fixture();
  const onConflict = vi.fn<SaveOptions["onConflict"]>();
  expect(libraryExtensions).toHaveLength(16);
  for (const ext of libraryExtensions) {
    const fileName = grant.fileName.replace("TxT", ext.toUpperCase());
    const expected = { ...grant, fileName };
    expect(await save(root, { grant: expected, onConflict })).toEqual(expected);
    expect(await readFile(join(root, fileName))).toEqual(data);
    expect((await stat(join(root, fileName))).nlink).toBe(1);
  }
  expect(onConflict).not.toHaveBeenCalled();
  expect(await readdir(root)).toHaveLength(libraryExtensions.length);
});

it("accepts the 50 MiB boundary using chunks and rejects oversize grants", async () => {
  expect(maxBytes).toBe(libraryFileLimit);
  const root = await fixture();
  const block = Buffer.alloc(256 * 1024, 72);
  const hash = createHash("sha256");
  for (let offset = 0; offset < maxBytes; offset += block.length) hash.update(block);
  async function* original() {
    for (let offset = 0; offset < maxBytes; offset += block.length) yield block;
  }
  const big = { ...grant, fileSize: maxBytes, sha256: hash.digest("hex") };
  await expect(save(root, { body: original(), grant: big })).resolves.toEqual(big);
  expect((await stat(join(root, big.fileName))).size).toBe(maxBytes);
  await expect(save(root, { grant: { ...big, fileSize: maxBytes + 1 } }))
    .rejects.toMatchObject({ code: "INTEGRITY" });
  expect(await readdir(root)).toEqual([big.fileName]);
});

it("rejects traversal, unsupported formats, ambiguous Unicode, devices and alternate streams", async () => {
  const root = await fixture();
  for (const name of [
    "../file.txt", "/a.pdf", "a/b.md", "..\\a.doc", "C:\\a.jpg", "C:doc.doc", "\\\\host\\a.txt",
    ".txt", "... .txt", "a.exe", "a.txt.", "a.txt ", "a.txt:b.txt", "lpt2.docx", "CON .zip",
    "AUX.data.png", "com¹.jpg", "conout$.pdf", "a\u202e.jpg", "b\u0000.txt", "x\u001b.txt",
    "x\u007f.txt", "x\udfff.txt", "a\nb.md", "a".repeat(252) + ".txt",
  ]) expect(validFileName(name), name).toBe(false);
  await expect(save(root, { grant: { ...grant, fileName: "../outside.txt" } }))
    .rejects.toMatchObject({ code: "SAVE_FAILED" });
  await expect(save(".")).rejects.toMatchObject({ code: "SAVE_FAILED" });
  expect(await readdir(root)).toEqual([]);
});

it("cleans its own partial files on truncation, corruption, disconnect or cancellation", async () => {
  const root = await fixture();
  for (const bytes of [data.subarray(1), Buffer.from([...data, 0]), Buffer.alloc(data.length)]) {
    await expect(save(root, { body: new Response(bytes).body! }))
      .rejects.toMatchObject({ code: "INTEGRITY" });
  }
  async function* interrupted() {
    yield data.subarray(0, 3);
    throw Error("sensitive upstream error");
  }
  await expect(save(root, { body: interrupted() }))
    .rejects.toMatchObject({ code: "INTERRUPTED", message: "INTERRUPTED" });
  const stop = new AbortController();
  async function* cancelled() {
    yield data.subarray(0, 3);
    stop.abort();
    yield data.subarray(3);
  }
  await expect(save(root, { body: cancelled(), signal: stop.signal }))
    .rejects.toMatchObject({ code: "CANCELLED" });
  expect(await readdir(root)).toEqual([]);
  expect(await save(root)).toEqual(grant);
});

it("never overwrites and asks again when another process claims the suggested name", async () => {
  const root = await fixture();
  const original = join(root, grant.fileName);
  await writeFile(original, "older");
  await expect(save(root)).rejects.toMatchObject({ code: "CANCELLED" });
  expect(await readdir(root)).toEqual([grant.fileName]);
  const second = grant.fileName.replace(".TxT", " (2).TxT");
  const third = grant.fileName.replace(".TxT", " (3).TxT");
  const requests: string[] = [];
  const saved = await save(root, {
    onConflict: async ({ suggestedName }) => {
      requests.push(suggestedName);
      if (requests.length === 1) await writeFile(join(root, suggestedName), "another", { flag: "wx" });
      return "rename";
    },
  });
  expect(requests).toEqual([second, third]);
  expect(saved.fileName).toBe(third);
  expect(await readFile(original, "utf8")).toBe("older");
  expect(await readFile(join(root, second), "utf8")).toBe("another");
  expect(await readFile(join(root, third))).toEqual(data);
  expect(await readdir(root)).toHaveLength(3);
});

it("rejects directory links and preserves existing symlink targets on name conflict", async () => {
  const root = await fixture();
  const folder = join(root, "folder");
  await mkdir(folder);
  await symlink(folder, join(root, "alias"), "dir");
  await expect(save(join(root, "alias"))).rejects.toMatchObject({ code: "SAVE_FAILED" });
  const existing = join(root, "existing.txt");
  await writeFile(existing, "keep");
  await symlink(existing, join(folder, grant.fileName));
  await expect(save(folder)).rejects.toMatchObject({ code: "CANCELLED" });
  expect(await readFile(existing, "utf8")).toBe("keep");
  expect(await readdir(folder)).toEqual([grant.fileName]);
});

it("forwards cancellation to the conflict prompt and ignores a late acceptance", async () => {
  const root = await fixture();
  const stop = new AbortController();
  await writeFile(join(root, grant.fileName), "older");
  await expect(save(root, {
    signal: stop.signal,
    onConflict: async (_conflict, signal) => {
      expect(signal).toBe(stop.signal);
      stop.abort();
      return "rename";
    },
  })).rejects.toMatchObject({ code: "CANCELLED" });
  expect(await readdir(root)).toEqual([grant.fileName]);
  expect(await readFile(join(root, grant.fileName), "utf8")).toBe("older");
});

it("detects changes to the on-disk bytes while waiting for user confirmation", async () => {
  const root = await fixture();
  await writeFile(join(root, grant.fileName), "older");
  await expect(save(root, {
    onConflict: async () => {
      const part = (await readdir(root)).find(name => name.endsWith(".part"))!;
      await writeFile(join(root, part), Buffer.alloc(data.length));
      return "rename";
    },
  })).rejects.toMatchObject({ code: "INTEGRITY" });
  expect(await readdir(root)).toEqual([grant.fileName]);
  expect(await readFile(join(root, grant.fileName), "utf8")).toBe("older");
});

it("does not unlink an unrelated replacement at the temporary file path", async () => {
  const root = await fixture();
  await writeFile(join(root, grant.fileName), "older");
  let part = "";
  await expect(save(root, {
    onConflict: async () => {
      part = (await readdir(root)).find(name => name.endsWith(".part"))!;
      await rename(join(root, part), join(root, "moved"));
      await writeFile(join(root, part), "other process", { flag: "wx" });
      return "rename";
    },
  })).rejects.toMatchObject({ code: "CLEANUP_FAILED" });
  expect(await readFile(join(root, part), "utf8")).toBe("other process");
  expect(await readdir(root)).toHaveLength(3);
});

it("rejects directory replacement while waiting for user confirmation", async () => {
  const root = await fixture();
  const selected = join(root, "selected");
  await mkdir(selected);
  await writeFile(join(selected, grant.fileName), "older");
  await expect(save(selected, {
    onConflict: async () => {
      await rename(selected, join(root, "moved"));
      await mkdir(selected);
      return "rename";
    },
  })).rejects.toMatchObject({ code: "CLEANUP_FAILED" });
  expect(await readdir(selected)).toEqual([]);
  expect(await readFile(join(root, "moved", grant.fileName), "utf8")).toBe("older");
});
