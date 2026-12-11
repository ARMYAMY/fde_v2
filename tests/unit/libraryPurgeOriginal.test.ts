import path from "node:path";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { cleanLibraryOriginal } from "../../api/core/project/cleanLibraryOriginal";

async function setup() {
  const root = await mkdtemp(path.join(process.env.FDE_TEST_ROOT!, "purge-original-"));
  await mkdir(path.join(root, "1"));
  const bytes = Buffer.from("original contents\n");
  const original = {
    storageKey: "1/fixture.txt", fileSize: bytes.length,
    fileSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const target = path.join(root, original.storageKey);
  await writeFile(target, bytes);
  return { root, bytes, original, target };
}

it("replays cleanup after unlink succeeded but its receipt was lost", async () => {
  const {root, original, target} = await setup();
  await cleanLibraryOriginal(root, original);
  await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(cleanLibraryOriginal(root, original)).resolves.toBeUndefined();
});

it("keeps replaced bytes and refuses ambiguous storage identities", async () => {
  const {root, bytes, original, target} = await setup();
  await expect(cleanLibraryOriginal(root, {...original, fileSha256: "0".repeat(64)})).rejects.toThrow();
  for (const key of ["1/../1/fixture.txt", "1/..", "/1/fixture.txt"]) {
    await expect(cleanLibraryOriginal(root, {...original, storageKey: key})).rejects.toThrow();
  }
  await symlink(target, path.join(root, "1/alias"));
  await expect(cleanLibraryOriginal(root, {...original, storageKey: "1/alias"})).rejects.toThrow();
  await link(target, path.join(root, "1/second"));
  await expect(cleanLibraryOriginal(root, original)).rejects.toThrow();
  expect(await readFile(target)).toEqual(bytes);
});

it("does not acknowledge unavailable storage as completed cleanup", async () => {
  const {root, original} = await setup();
  await expect(cleanLibraryOriginal(path.join(root, "unmounted"), original)).rejects.toThrow();
  await expect(cleanLibraryOriginal(root, {...original, storageKey: "2/fixture.txt"})).rejects.toThrow();
});
