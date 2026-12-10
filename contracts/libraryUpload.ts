import { REQUIREMENT_STAGES } from "./requirementStage";

export const libraryFileLimit = 50 * 1024 ** 2;
export const libraryTotalLimit = 100 * 1024 ** 3;
export const libraryRequestLimit = libraryFileLimit + 256 * 1024;
export const libraryStages: readonly string[] = [...REQUIREMENT_STAGES, "其他"];
export const libraryExtensions = [
  "pdf",
  "docx",
  "doc",
  "md",
  "txt",
  "pptx",
  "ppt",
  "xlsx",
  "xls",
  "html",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "mp3",
  "zip",
] as const;
export function withinLibraryCapacity(used: number, size: number) {
  return (
    size > 0 && size <= libraryFileLimit && used + size <= libraryTotalLimit
  );
}
