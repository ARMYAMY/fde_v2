import { expect, it } from "vitest";
import {
  previewFormat,
  previewText,
} from "../src/features/project/library/previewFormat";

it("keeps untrusted HTML, archives and a misleading original filename out of inline viewers", () => {
  expect(previewFormat("active.HTML", "text/html")).toBe("download");
  expect(previewFormat("active.pdf", "text/html")).toBe("download");
  expect(previewFormat("archive.ZIP", "application/zip")).toBe("download");
});
it("reads UTF-16 in either byte order and preserves whitespace and markup as text", async () => {
  for (const data of [
    Uint8Array.of(0xff, 0xfe, 0x20, 0, 60, 0, 62, 0, 13, 0, 10, 0),
    Uint8Array.of(0xfe, 0xff, 0, 0x20, 0, 60, 0, 62, 0, 13, 0, 10),
  ]) {
    expect(await previewText(new Blob([data]))).toEqual({
      text: " <>\r\n",
      truncated: false,
    });
  }
});
it("limits text previews without treating a split UTF-8 code point as a corrupt original", async () => {
  const prefix = "x".repeat(199999);
  await expect(previewText(new Blob([prefix + "你"]))).resolves.toEqual({
    text: prefix,
    truncated: true,
  });
  await expect(
    previewText(new Blob([Uint8Array.of(0xff, 0x80)]))
  ).rejects.toThrow();
});
