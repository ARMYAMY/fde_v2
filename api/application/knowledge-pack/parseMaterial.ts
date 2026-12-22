import { extname } from "node:path";
import { readFile, stat } from "node:fs/promises";
import type { OriginalRef } from "@contracts/knowledgeMaterials";
import { MAX_VISIT_MATERIAL_LENGTH } from "@contracts/visitMaterials";
import { MAX_DOCUMENT_BYTES } from "../../services/documentParserConstants";
import { parseInChildProcess } from "../../services/documentParserProcess";
import type { CustomerActor } from "../../services/customerPolicy";
import { materialDigest } from "./materials";

// Only the server-side store resolves a private immutable object. No path in the client contract.
type Open = (actor:CustomerActor,ref:OriginalRef) => Promise<string|null>;
export async function parseMaterial(actor:CustomerActor,ref:OriginalRef,open:Open,signal?:AbortSignal) {
  signal?.throwIfAborted();
  const file = await open(actor,ref);
  if (!file) throw Error("材料不可用，请重新核对权限");
  const ext = extname(file).toLowerCase();
  const plain = ext === ".txt" || ext === ".md";
  if (!plain && ![".pdf",".docx",".pptx",".xls",".xlsx",".png",".jpg",".jpeg",".webp"].includes(ext))
    throw Error("不支持此文档格式");
  const info = await stat(file);
  if (!info.isFile() || !info.size || info.size > (plain ? MAX_VISIT_MATERIAL_LENGTH : MAX_DOCUMENT_BYTES))
    throw Error("材料为空或超过大小限制");
  const bytes = await readFile(file,{signal});
  if (bytes.length !== info.size || materialDigest(bytes) !== ref.digest) throw Error("材料已变化，请重新选择");
  const parsed = plain ? {text:new TextDecoder("utf-8",{fatal:true}).decode(bytes),
    parserType:"text",locators:[],requiresReview:false} : await parseInChildProcess(file,{signal});
  signal?.throwIfAborted();
  if (!parsed.text.trim() || parsed.text.includes("\0") || parsed.text.length > MAX_VISIT_MATERIAL_LENGTH)
    throw Error("请检查材料正文或改用粘贴文字");
  if (await open(actor,ref) !== file) throw Error("材料已失效或权限已变化");
  return parsed;
}
