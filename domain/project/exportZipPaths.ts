import { libraryStage } from "./libraryMetadata";
import { libraryExtensions } from "../../contracts/libraryUpload";

// Bound each UTF-8 component, leaving space for suffixes and the original extension.
function safeStem(value: string) {
  const normalized = value.normalize("NFC").replace(/[<>:"/\\|?*#%[\]\u202a-\u202e\u2066-\u2069]/gu, "_");
  let stem = "";
  let bytes = 0;
  for (const ch of normalized) {
    const point = ch.codePointAt(0)!;
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    if (bytes > 160) break;
    stem += point < 32 || point === 127 ? "_" : ch;
  }
  stem = stem.replace(/^[. ]+|[. ]+$/g, "") || "资料";
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(stem) ? "_" + stem : stem;
}

export function createZipPaths() {
  const allocated = new Set<string>();
  const next = new Map<string, number>();
  function allocate(directory: string, title: string, original: string) {
    const extension = original.match(/\.([a-z0-9]+)$/i)?.[1];
    if (!extension || !libraryExtensions.some(ext => ext === extension.toLowerCase()))
      throw Error("无法确认原文件格式，请核对资料");
    const suffix = "." + extension;
    const bare = title.toLowerCase().endsWith(suffix.toLowerCase()) ? title.slice(0, -suffix.length) : title;
    const stem = directory + "/" + safeStem(bare);
    const key = (stem + suffix).toLowerCase();
    let index = next.get(key) ?? 1;
    let path: string;
    do {
      path = stem + (index === 1 ? "" : " (" + index + ")") + suffix;
      index++;
    } while (allocated.has(path.toLowerCase()));
    allocated.add(path.toLowerCase());
    next.set(key, index);
    return path;
  }
  return {
    library(title: string, original: string, stage: string | null) {
      return allocate("资料/" + libraryStage(stage), title, original);
    },
    architecture(name: string) { return allocate("架构图片", name, name); },
    risk(name: string) { return allocate("风险图片", name, name); },
  };
}
