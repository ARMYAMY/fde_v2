import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  withinLibraryCapacity,
  libraryFileLimit,
  libraryTotalLimit,
} from "../../contracts/libraryUpload";
import { verifiedLibraryMime } from "../../api/core/project/libraryFormat";
import { storeLibraryOriginal } from "../../api/core/project/storeLibraryOriginal";

it("accepts exact file and aggregate limits and rejects the next byte", () => {
  expect(
    withinLibraryCapacity(
      libraryTotalLimit - libraryFileLimit,
      libraryFileLimit
    )
  ).toBe(true);
  expect(withinLibraryCapacity(0, libraryFileLimit + 1)).toBe(false);
  expect(withinLibraryCapacity(libraryTotalLimit, 1)).toBe(false);
  expect(withinLibraryCapacity(0, 0)).toBe(false);
});
it.each([
  "pdf",
  "jpeg",
  "png",
  "webp",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "xls",
  "xlsx",
  "zip",
  "mp3",
  "html",
  "md",
  "txt",
])("rejects binary noise declared as %s", ext => {
  expect(verifiedLibraryMime(ext, Buffer.alloc(512))).toBeUndefined();
});
it("removes only the exclusive file from the failed registration or duplicate attempt", async () => {
  const root = await mkdtemp(path.join(process.env.TEMP!, "library-store-"));
  const bytes = Buffer.from("original");
  const save = (register: (key: string) => { duplicate: boolean }) =>
    storeLibraryOriginal(root, 1, "txt", bytes, randomUUID(), register);
  let key = "";
  await save(storageKey => {
    key = storageKey;
    return { duplicate: false };
  });
  await expect(
    save(() => {
      throw Error("fixture registration failed");
    })
  ).rejects.toThrow("registration failed");
  await save(() => ({ duplicate: true }));
  expect(await readdir(path.join(root, "1"))).toEqual([path.basename(key)]);
  expect(await readFile(path.join(root, key))).toEqual(bytes);
  const blocked = path.join(root, "blocked");
  await writeFile(blocked, "fixture");
  const register = vi.fn(() => ({ duplicate: false }));
  await expect(
    storeLibraryOriginal(blocked, 2, "txt", bytes, randomUUID(), register)
  ).rejects.toThrow();
  expect(register).not.toHaveBeenCalled();
});
