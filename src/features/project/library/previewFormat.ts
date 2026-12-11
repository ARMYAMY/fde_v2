/** Choose the renderer from the original filename and server MIME, never the editable title. */
export function previewFormat(filename: string, contentType: string) {
  const ext = filename.split(".").pop()?.toLowerCase();
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const matches = (...types: string[]) =>
    !mime || mime === "application/octet-stream" || types.includes(mime);
  if (ext === "pdf" && matches("application/pdf")) return "pdf";
  if (ext === "png" && matches("image/png")) return "image";
  if ((ext === "jpg" || ext === "jpeg") && matches("image/jpeg"))
    return "image";
  if (ext === "webp" && matches("image/webp")) return "image";
  if (ext === "mp3" && matches("audio/mpeg", "audio/mp3")) return "audio";
  if (
    (ext === "txt" || ext === "md") &&
    matches("text/plain", "text/markdown", "text/x-markdown")
  )
    return "text";
  return "download";
}

export async function previewText(blob: Blob) {
  const limit = 200_000;
  const bytes = new Uint8Array(await blob.slice(0, limit).arrayBuffer());
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255
        ? "utf-16be"
        : "utf-8";
  const truncated = blob.size > bytes.length;
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes, {
    stream: truncated,
  });
  return { text, truncated };
}
