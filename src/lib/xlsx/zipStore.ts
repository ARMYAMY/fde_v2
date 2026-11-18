/**
 * 最小 ZIP 写入器（STORE，不压缩），浏览器与 Node 通用。
 * .xlsx 本质是 ZIP + OOXML；Excel/SheetJS/openpyxl 均能读取未压缩条目，
 * 这样前端导出不必引入压缩库，也不依赖 node:zlib。
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; data: Uint8Array };

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
/** 2026-11-17 00:00 的 DOS 日期，固定时间戳便于产物可复现比对。 */
const DOS_DATE = ((2026 - 1980) << 9) | (11 << 5) | 17;
const DOS_TIME = 0;

function encodeName(name: string): Uint8Array {
  return new TextEncoder().encode(name);
}

/** 生成 ZIP 文件内容；条目按传入顺序写入。 */
export function createStoredZip(entries: readonly ZipEntry[]): Uint8Array {
  const encoded = entries.map(entry => ({ name: encodeName(entry.name), data: entry.data }));
  let localSize = 0;
  let centralSize = 0;
  for (const entry of encoded) {
    localSize += 30 + entry.name.length + entry.data.length;
    centralSize += 46 + entry.name.length;
  }
  const output = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(output.buffer);
  let localOffset = 0;
  let centralOffset = localSize;

  for (const entry of encoded) {
    const crc = crc32(entry.data);
    // local file header
    view.setUint32(localOffset, LOCAL_SIG, true);
    view.setUint16(localOffset + 4, 20, true);
    view.setUint16(localOffset + 6, UTF8_FLAG, true);
    view.setUint16(localOffset + 8, 0, true); // method: stored
    view.setUint16(localOffset + 10, DOS_TIME, true);
    view.setUint16(localOffset + 12, DOS_DATE, true);
    view.setUint32(localOffset + 14, crc, true);
    view.setUint32(localOffset + 18, entry.data.length, true);
    view.setUint32(localOffset + 22, entry.data.length, true);
    view.setUint16(localOffset + 26, entry.name.length, true);
    view.setUint16(localOffset + 28, 0, true);
    output.set(entry.name, localOffset + 30);
    output.set(entry.data, localOffset + 30 + entry.name.length);

    // central directory header
    view.setUint32(centralOffset, CENTRAL_SIG, true);
    view.setUint16(centralOffset + 4, 20, true);
    view.setUint16(centralOffset + 6, 20, true);
    view.setUint16(centralOffset + 8, UTF8_FLAG, true);
    view.setUint16(centralOffset + 10, 0, true);
    view.setUint16(centralOffset + 12, DOS_TIME, true);
    view.setUint16(centralOffset + 14, DOS_DATE, true);
    view.setUint32(centralOffset + 16, crc, true);
    view.setUint32(centralOffset + 20, entry.data.length, true);
    view.setUint32(centralOffset + 24, entry.data.length, true);
    view.setUint16(centralOffset + 28, entry.name.length, true);
    view.setUint16(centralOffset + 30, 0, true);
    view.setUint16(centralOffset + 32, 0, true);
    view.setUint16(centralOffset + 34, 0, true);
    view.setUint16(centralOffset + 36, 0, true);
    view.setUint32(centralOffset + 38, 0, true);
    view.setUint32(centralOffset + 42, localOffset, true);
    output.set(entry.name, centralOffset + 46);

    localOffset += 30 + entry.name.length + entry.data.length;
    centralOffset += 46 + entry.name.length;
  }

  // end of central directory
  const end = centralOffset;
  view.setUint32(end, END_SIG, true);
  view.setUint16(end + 4, 0, true);
  view.setUint16(end + 6, 0, true);
  view.setUint16(end + 8, encoded.length, true);
  view.setUint16(end + 10, encoded.length, true);
  view.setUint32(end + 12, centralSize, true);
  view.setUint32(end + 16, localSize, true);
  view.setUint16(end + 20, 0, true);

  return output;
}
