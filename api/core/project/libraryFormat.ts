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

// ZIP local header, central directory, end, ZIP64 end/locator and data
// descriptor. Minifiers can preserve the last byte as a JS backspace escape.
const zipMarkers = [
  "PK\x03\x04",
  "PK\x03\\x04", // Raw 03 followed by literal JS escape bytes 5c 78 30 34.
  "PK\x01\x02",
  "PK\x05\x06",
  "PK\x06\x06",
  "PK\x06\x07",
  "PK\x06\\x07", // Raw 06 followed by literal JS escape bytes 5c 78 30 37.
  "PK\x07\x08",
  "PK\x07\\b",
];

// Return the matching closing quote. Never interpret or rewrite the script.
function zipMarkerEnd(text: string, start: number) {
  const quote = text[start];
  if (quote !== '"' && quote !== "'" && quote !== "`") return -1;
  for (const marker of zipMarkers) {
    const end = start + 1 + marker.length;
    if (text.startsWith(marker, start + 1) && text[end] === quote) return end;
  }
  return -1;
}

function validText(text: string, html: boolean): boolean {
  if (
    html &&
    !/<(?:!doctype\s+html|html|head|body|div|p|article)(?:\s|>)/i.test(text)
  )
    return false;

  const open = /<script(?=[\s>])[^<>]*>/gi;
  const close = /<\/script\s*>/gi;
  let bodyStart = 0;
  let bodyEnd = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 || code === 9 || code === 10 || code === 12 || code === 13)
      continue;
    if (!html) return false;

    // The first control must follow a quote and PK, inside a complete script.
    const start = i - 3;
    const end = zipMarkerEnd(text, start);
    if (end < 0) return false;
    // Search only on encountering a marker, never rescan previous blocks.
    while (i >= bodyEnd) {
      if (!open.test(text) || open.lastIndex > start) return false;
      bodyStart = open.lastIndex;
      close.lastIndex = bodyStart;
      const closingTag = close.exec(text);
      if (!closingTag) return false;
      bodyEnd = closingTag.index;
      open.lastIndex = close.lastIndex;
    }
    if (start < bodyStart || end >= bodyEnd) return false;
    i = end;
  }
  return true;
}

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
        valid = validText(text, ext === "html");
      } catch {
        return;
      }
      break;
    }
  }
  return valid ? mime[ext] : undefined;
}
