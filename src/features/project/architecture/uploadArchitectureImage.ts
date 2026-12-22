import type { ArchitecturePicture } from "@contracts/projectArchitecture";

/** Publication needs a receipt for this draft image, not just a successful HTTP status. */
export async function uploadArchitectureImage(
  projectId: number,
  draftId: string,
  key: string,
  name: string,
  file: Blob
) {
  const data = new FormData();
  data.set("key", key);
  data.set("draftId", draftId);
  data.set("file", file, name);
  const response = await fetch(`/api/project-architecture/${projectId}/uploads`, {
    method: "POST",
    credentials: "include",
    body: data,
  }).catch(() => {
    throw Error("图片上传连接中断，已保留草稿，请重试保存");
  });
  const result: (Partial<ArchitecturePicture> & { error?: string }) | null =
    await response.json().catch(() => null);
  if (!response.ok) {
    if (typeof result?.error === "string" && result.error.trim())
      throw Error(result.error);
    throw Error(`图片上传失败（HTTP ${response.status}），已保留草稿，请重试保存`);
  }
  if (result?.id !== key || result.size !== file.size || result.mimeType !== file.type)
    throw Error("未收到匹配的图片上传回执，已保留草稿，请重试保存");
}
