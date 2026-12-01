const textExtensions = [".md", ".txt"];
const binaryExtensions = [
  ".pdf",
  ".docx",
  ".xls",
  ".xlsx",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
];
export const projectSourceAccept = [
  ...textExtensions,
  ...binaryExtensions,
].join(",");

export function sourceUploadKind(name: string) {
  const ext = /\.[^.]+$/.exec(name.toLowerCase())?.[0] ?? "";
  if (textExtensions.includes(ext)) return "text";
  if (binaryExtensions.includes(ext)) return "binary";
  return null;
}

export function requireSourceUploadKind(name: string) {
  const kind = sourceUploadKind(name);
  if (!kind)
    throw new Error(
      `${name} 的文件格式暂不支持，请选择 ${projectSourceAccept} 文件。`
    );
  return kind;
}

type TextSource = {
  projectId: number;
  expectedProjectVersion: number;
  title: string;
  occurredAt: Date;
  sourceType: "note";
  contentText: string;
};

export async function uploadProjectSource(
  file: Blob,
  name: string,
  projectId: number,
  expectedProjectVersion: number,
  createText: (input: TextSource) => Promise<{ id: number }>
) {
  const kind = requireSourceUploadKind(name);
  if (kind === "text") {
    const contentText = (await file.text()).trim();
    if (!contentText || contentText.length > 200_000)
      throw new Error(`${name} 的正文须为 1 至 200000 个字符。`);
    const item = await createText({
      projectId,
      expectedProjectVersion,
      title: name,
      occurredAt: new Date(),
      sourceType: "note",
      contentText,
    });
    return { id: item.id, duplicate: false };
  }
  const form = new FormData();
  form.append("file", file, name);
  form.append("projectId", String(projectId));
  form.append("expectedProjectVersion", String(expectedProjectVersion));
  form.append("title", name);
  form.append("occurredAt", new Date().toISOString());
  const response = await fetch("/api/project-files/upload", {
    method: "POST",
    body: form,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `${name} 上传失败`);
  return { id: Number(result.item.id), duplicate: result.duplicate === true };
}
