/** All headings and list markers are supplied by the template, never by stored text. */
export function markdownText(value: string): string {
  return (
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/[\\\x60*_[\]#!|~$^]/g, "\\$&")
      .replace(/\r\n?|\n|\u2028|\u2029/g, "<br>")
      // A standalone paragraph may otherwise become a list, horizontal rule or code block.
      .replace(/^([+-])(?=[ \t]|$)|^-(?=-)/, "\\$&")
      .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, "$1\\$2")
      .replace(/^[ \t]+/, spaces =>
        spaces.replaceAll(" ", "&#32;").replaceAll("\t", "&#9;")
      )
      .replaceAll("\0", "�")
  );
}

/** A relative path supplied by the ZIP packager, never a URL from user content. */
export function imageReference(name: string, path?: string): string {
  const label = markdownText(name);
  if (!path) return label;
  if (
    path.split("/").some(part => !part || part === "." || part === "..") ||
    /[:\\]/.test(path)
  )
    throw Error("图片路径无效");
  return (
    "![" +
    label +
    "](<" +
    path.replace(/[<>%#?&\p{Cc}]/gu, encodeURIComponent) +
    ">)"
  );
}

export function requirementState(tasks: readonly { status: string }[]): string {
  if (!tasks.length) return "未开始";
  const active = tasks.filter(t => t.status !== "cancelled");
  if (!active.length) return "已取消";
  if (active.every(t => t.status === "done")) return "已完成";
  if (active.some(t => t.status === "blocked")) return "受阻";
  return active.some(t => t.status === "done" || t.status === "in_progress")
    ? "进行中"
    : "未开始";
}
