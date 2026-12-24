import { transcribeAudio } from "@/lib/senseaudio";
import { MAX_VISIT_MATERIAL_LENGTH } from "@contracts/visitMaterials";
import { restoreSelection, type MaterialRow } from "./selectedMaterials";
import { uploadName, type OriginalRef } from "@contracts/knowledgeMaterials";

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
export type Transport = {
  lookup:(id:string)=>Promise<MaterialRow|null>;
  stage:(operation:Operation,file:File)=>Promise<MaterialRow>;
};

// Retry uses the saved operation number. Changed inputs must be given a new number.
export async function resumeUpload(api:Transport,operation:Operation,file?:File) {
  const name = uploadName.parse(operation.name);
  if (file && uploadName.parse(file.name) !== name) throw Error("材料与原上传记录不一致");
  const known = await api.lookup(operation.operationId);
  if (known) {
    if (known.operationId !== operation.operationId || known.name !== name ||
      known.position !== operation.position)
      throw Error("材料与原上传记录不一致");
    if (known.status === "expired") throw Error("材料已过期，请重新选择并核对");
    if (file && known.status !== "ready") return api.stage(operation,file);
    if (file && known.status === "ready") {
      const bytes = await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
      const digest = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
      if (digest !== known.ref.digest) throw Error("材料已变化，请作为新版本重新核对");
    }
    return known;
  }
  if (!file) throw Error("未找到上传记录，请重新选择材料");
  return api.stage(operation,file);
}

type Uploaded = {
  operationId:string; name:string; position:number; status:MaterialRow["status"]; reviewRequired?:boolean;
  ref?:Extract<import("@contracts/knowledgeMaterials").MaterialRef,{kind:"staged"}>;
};
type MaterialClient = {
  preview:{mutate:(input:{draftId:string;visit:null;refs:OriginalRef[]})=>Promise<{content:string;contentDigest:string}>};
  confirm:{mutate:(input:{draftId:string;operationId:string;sourceId:string;version:number;digest:string;contentDigest:string})=>Promise<Uploaded>};
  lookup:{query:(input:{draftId:string;operationId:string})=>Promise<Uploaded|null>};
  stage:{mutate:(input:Operation & {draftId:string;data:string})=>Promise<Uploaded>};
  list:{query:(input:{draftId:string})=>Promise<Uploaded[]>};
  retry:{mutate:(input:{draftId:string;operationId:string})=>Promise<Uploaded>};
};

export function draftTransport(client:MaterialClient,draftId:string,canArchive:boolean) {
  function row(file:Uploaded):MaterialRow {
    const base = {name:file.name,operationId:file.operationId,position:file.position,selected:false,canArchive};
    if (file.status !== "ready") return {...base,status:file.status};
    if (!file.ref) throw Error("已读取的材料缺少版本，请重新核对");
    return {...base,status:"ready",ref:file.ref,reviewRequired:file.reviewRequired};
  }
  return {
    async inspect(operationId:string,ref:OriginalRef) {
      const {sourceId,version,digest} = ref;
      const {content,contentDigest} = await client.preview.mutate({draftId,visit:null,refs:[{...ref,archiveOriginal:false}]});
      return {content,confirm:async()=>row(await client.confirm.mutate({
        draftId,operationId,sourceId,version,digest,contentDigest,
      }))};
    },
    async list(saved:OriginalRef[] = []) {
      return restoreSelection((await client.list.query({draftId})).map(row),saved);
    },
    async retry(operationId:string) { return row(await client.retry.mutate({draftId,operationId})); },
    async lookup(operationId:string) {
      const file = await client.lookup.query({draftId,operationId});
      return file ? row(file) : null;
    },
    async stage(op:Operation,file:File) {
      if (!file.size || file.size > 10*1024*1024) throw Error("文件为空或超出大小限制");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const chunks:string[] = [];
      for (let i=0;i<bytes.length;i+=16384)
        chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
      return row(await client.stage.mutate({...op,draftId,data:btoa(chunks.join(""))}));
    },
  };
}
