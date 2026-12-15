import { loadImage, createCanvas } from "@napi-rs/canvas";
import { inspectArchitectureImage } from "./projectArchitectureFiles";
import { riskImageLimits } from "../../contracts/projectRiskImages";

function validatePngChunks(bytes: Buffer) {
  let offset = 8, hasPixels = false;
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset), end = offset + 8 + size;
    if (end + 4 > bytes.length) throw Error("PNG图片数据不完整");
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end; i++) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(end)) throw Error("PNG图片内容校验失败");
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (type === "acTL") throw Error("暂不支持动态图，请上传静态图片");
    if (type === "IDAT") hasPixels = true;
    offset = end + 4;
  }
  if (offset !== bytes.length || !hasPixels) throw Error("PNG图片数据不完整");
}

/** Read dimensions before allocating decoded pixels; never load a client URL. */
function dimensions(b: Buffer, type: string): [number, number] {
  if (type === "image/png" && b.length >= 45 && b.toString("ascii", 12, 16) === "IHDR" &&
      b.toString("hex", b.length - 12) === "0000000049454e44ae426082")
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (type === "image/jpeg" && b.at(-2) === 255 && b.at(-1) === 217) {
    let offset = 2;
    while (offset + 8 < b.length) {
      if (b[offset++] !== 255) break;
      while (b[offset] === 255) offset++;
      const marker = b[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      const length = b.readUInt16BE(offset);
      if (length < 2 || offset + length > b.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
        return [b.readUInt16BE(offset + 5), b.readUInt16BE(offset + 3)];
      offset += length;
    }
  }
  if (type === "image/webp" && b.length >= 30 && b.readUInt32LE(4) + 8 === b.length) {
    const chunk = b.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      if (b[20] & 2) throw Error("暂不支持动态图，请上传静态图片");
      return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    }
    if (chunk === "VP8 " && b.toString("hex", 23, 26) === "9d012a")
      return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (chunk === "VP8L" && b[20] === 47) {
      const bits = b.readUInt32LE(21);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
  }
  throw Error("图片损坏或格式不受支持");
}
export async function inspectRiskImage(file: File, bytes: Uint8Array) {
  const metadata = inspectArchitectureImage(file, bytes);
  const buffer = Buffer.from(bytes);
  if (metadata.mimeType === "image/png") validatePngChunks(buffer);
  const [width, height] = dimensions(buffer, metadata.mimeType);
  if (!width || !height || width > riskImageLimits.dimension || height > riskImageLimits.dimension ||
      width * height > riskImageLimits.pixels) throw Error("图片尺寸不能超过8192像素或1600万像素总量");
  try {
    const decoded = await loadImage(buffer);
    if (!((decoded.width === width && decoded.height === height) ||
      (decoded.width === height && decoded.height === width))) throw Error();
    // Force pixel decoding, including formats whose header can be read despite corrupt data.
    const canvas = createCanvas(1, 1);
    canvas.getContext("2d").drawImage(decoded, 0, 0, 1, 1);
    canvas.getContext("2d").getImageData(0, 0, 1, 1);
  } catch { throw Error("图片内容损坏，无法解码"); }
  return metadata;
}
