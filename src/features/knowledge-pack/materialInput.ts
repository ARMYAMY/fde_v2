import { transcribeAudio } from "@/lib/senseaudio";
import { MAX_VISIT_MATERIAL_LENGTH } from "@contracts/visitMaterials";
import type { MaterialRow } from "./selectedMaterials";

// Called on an explicit user action. Only the corrected text may enter the text pipeline.
// The audio file itself is not advertised as an archived original.
export async function transcribeForReview(file:File,signal:AbortSignal) {
  signal.throwIfAborted();
  if (!/\.(wav|mp3|ogg|flac|aac|m4a|webm)$/i.test(file.name) ||
    !file.size || file.size > 10*1024*1024) throw Error("请选择不超过 10 MB 的录音文件");
  const result = await transcribeAudio(file,{signal});
  signal.throwIfAborted();
  if (!result.text.trim()) throw Error("录音未返回可核对的正文");
  return result.text;
}

export function textMaterial(text:string) {
  if (!text.trim() || text.includes("\0") || new TextEncoder().encode(text).length > MAX_VISIT_MATERIAL_LENGTH)
    throw Error("请检查正文和长度");
  return new File([text],"补充文字.txt",{type:"text/plain"});
}

type Operation = {operationId:string;name:string;position:number};
type Transport = {
  lookup:(id:string)=>Promise<MaterialRow|null>;
  stage:(operation:Operation,file:File)=>Promise<MaterialRow>;
};

// Retry uses the saved operation number. Changed inputs must be given a new number.
export async function resumeUpload(api:Transport,operation:Operation,file?:File) {
  const known = await api.lookup(operation.operationId);
  if (known) {
    if (known.operationId !== operation.operationId || known.name !== operation.name)
      throw Error("材料与原上传记录不一致");
    if (known.status === "expired") throw Error("材料已过期，请重新选择并核对");
    if (file && known.status === "ready") {
      const bytes = await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
      const digest = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
      if (digest !== known.ref.digest) throw Error("材料已变化，请作为新版本重新核对");
    }
    return known;
  }
  if (!file || operation.name !== file.name) throw Error("未找到上传记录，请重新选择材料");
  return api.stage(operation,file);
}
