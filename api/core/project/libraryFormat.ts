import { CFB } from "xlsx";

// Inspect central-directory names without inflating entries or following paths.
function zipNames(b: Buffer): Set<string> | undefined {
  for (let end = b.length - 22; end >= Math.max(0, b.length - 65557); end--) {
    if (
      b.readUInt32LE(end) !== 0x06054b50 ||
      end + 22 + b.readUInt16LE(end + 20) !== b.length
    )
      continue;
    const count = b.readUInt16LE(end + 10);
    let pos = b.readUInt32LE(end + 16);
    if (pos + b.readUInt32LE(end + 12) !== end || b.readUInt32LE(end + 4) !== 0)
      return;
    const names = new Set<string>();
    for (let i = 0; i < count; i++) {
      if (pos + 46 > end || b.readUInt32LE(pos) !== 0x02014b50) return;
      const local = b.readUInt32LE(pos + 42);
      if (local + 30 > pos || b.readUInt32LE(local) !== 0x04034b50) return;
      const len = b.readUInt16LE(pos + 28);
      names.add(b.toString("utf8", pos + 46, pos + 46 + len));
      pos += 46 + len + b.readUInt16LE(pos + 30) + b.readUInt16LE(pos + 32);
    }
    if (pos === end) return names;
  }
}

const mime: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  ppt: "application/vnd.ms-powerpoint",
  xls: "application/vnd.ms-excel",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp3: "audio/mpeg",
};

export function verifiedLibraryMime(
  ext: string,
  b: Buffer
): string | undefined {
  const starts = (hex: string) =>
    b.subarray(0, hex.length / 2).equals(Buffer.from(hex, "hex"));
  let valid = false;
  switch (ext) {
    case "docx":
    case "pptx":
    case "xlsx":
    case "zip": {
      const names = zipNames(b);
      const part = {
        docx: "word/document.xml",
        pptx: "ppt/presentation.xml",
        xlsx: "xl/workbook.xml",
      };
      valid =
        !!names &&
        (ext === "zip" ||
          (names.has("[Content_Types].xml") && names.has(part[ext])));
      break;
    }
    case "doc":
    case "ppt":
    case "xls": {
      if (!starts("d0cf11e0a1b11ae1") || b.length < 512) break;
      try {
        const compound = CFB.read(b, { type: "buffer" });
        const streams =
          ext === "doc"
            ? ["WordDocument"]
            : ext === "ppt"
              ? ["PowerPoint Document"]
              : ["Workbook", "Book"];
        valid = streams.some(name => !!CFB.find(compound, "/" + name)?.size);
      } catch {
        return;
      }
      break;
    }
    case "pdf":
      valid =
        b.toString("ascii", 0, 5) === "%PDF-" &&
        b.subarray(-2048).includes("%%EOF");
      break;
    case "jpg":
    case "jpeg":
      valid = starts("ffd8ff") && b.lastIndexOf(Buffer.from("ffd9", "hex")) > 2;
      break;
    case "png":
      valid =
        starts("89504e470d0a1a0a") &&
        b.length >= 33 &&
        b.readUInt32BE(8) === 13 &&
        b.toString("ascii", 12, 16) === "IHDR";
      break;
    case "webp":
      valid =
        starts("52494646") &&
        b.toString("ascii", 8, 12) === "WEBP" &&
        ["VP8 ", "VP8L", "VP8X"].includes(b.toString("ascii", 12, 16));
      break;
    case "mp3": {
      let pos = 0;
      if (starts("494433")) {
        if (b.length < 10 || b.subarray(6, 10).some(byte => byte > 127)) break;
        pos =
          10 + b.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0);
        if (b[3] === 4 && b[5] & 16) pos += 10;
      }
      valid =
        pos + 4 <= b.length &&
        b[pos] === 255 &&
        (b[pos + 1] & 0xe6) === 0xe2 &&
        (b[pos + 1] & 0x18) !== 8 &&
        b[pos + 2] >> 4 !== 15 &&
        (b[pos + 2] & 12) !== 12;
      break;
    }
    case "md":
    case "txt":
    case "html": {
      const encoding = starts("fffe")
        ? "utf-16le"
        : starts("feff")
          ? "utf-16be"
          : "utf-8";
      try {
        const text = new TextDecoder(encoding, { fatal: true }).decode(b);
        let binary = false;
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          if (
            code < 32 &&
            code !== 9 &&
            code !== 10 &&
            code !== 12 &&
            code !== 13
          ) {
            binary = true;
            break;
          }
        }
        valid =
          !binary &&
          (ext !== "html" ||
            /<(?:!doctype\s+html|html|head|body|div|p|article)(?:\s|>)/i.test(
              text
            ));
      } catch {
        return;
      }
      break;
    }
  }
  return valid ? mime[ext] : undefined;
}
