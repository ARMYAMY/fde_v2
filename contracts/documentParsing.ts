export const INVALID_PDF_CODE = "INVALID_PDF_STRUCTURE";
export const INVALID_PDF_MESSAGE =
  "PDF文件结构无效或不完整，原文件已保留。请重新导出有效PDF后上传，或改用Word文件、粘贴正文；对同一文件重新解析不能修复内容。";

/** Recognize both the stable code and the historical PDF.js error on read. */
export function isInvalidPdfStructure(value: unknown): boolean {
  const message = value instanceof Error ? value.message : value;
  return typeof message === "string" &&
    (message === INVALID_PDF_CODE || /^Invalid PDF structure\.?$/i.test(message.trim()));
}
