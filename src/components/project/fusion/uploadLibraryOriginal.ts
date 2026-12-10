import { createBusinessId } from "@/lib/businessId";

const attempts = new WeakMap<
  File,
  { projectId: number; stage: string; id: string; occurredAt: string }
>();
export async function uploadLibraryOriginal(
  file: File,
  projectId: number,
  version: number,
  stage: string
) {
  const previous = attempts.get(file);
  const attempt =
    previous?.projectId === projectId && previous.stage === stage
      ? previous
      : { projectId, stage, id: createBusinessId(), occurredAt: new Date().toISOString() };
  attempts.set(file, attempt);
  const form = new FormData();
  form.set("file", file);
  form.set("projectId", String(projectId));
  form.set("expectedProjectVersion", String(version));
  form.set("occurredAt", attempt.occurredAt);
  form.set("title", file.name);
  form.set("materialStage", stage);
  form.set("operationId", attempt.id);
  const response = await fetch("/api/project-files/upload", {
    method: "POST",
    body: form,
  });
  const result = await response.json().catch(() => null);
  if (!result)
    throw new Error(
      response.status === 413 ? "单文件最大50 MiB" : "上传结果未确认，请重试"
    );
  if (
    !response.ok ||
    !Number.isSafeInteger(result.item?.id) ||
    result.operationId !== attempt.id
  )
    throw new Error(result.error || "上传结果未确认，请重试");
  attempts.delete(file);
  return { id: Number(result.item.id), duplicate: result.duplicate === true };
}
