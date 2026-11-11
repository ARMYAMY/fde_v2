import { createHash } from "node:crypto";

export type TypeIssue = { file: string; code: number; message: string; sourceLine: string };
function stableMessage(message: string) {
  // TS can print an equivalent literal union in a different order after an
  // unrelated import is added. Keep source/code/count matching exact otherwise.
  return message.replace(/\s+/g, " ").trim().replace(/(?:"[^"\r\n]+"|'[^'\r\n]+')(?:\s*\|\s*(?:"[^"\r\n]+"|'[^'\r\n]+'))+/g,
    union => union.split(/\s*\|\s*/).sort().join(" | "));
}
export function typeIssueKey(issue: TypeIssue) {
  return createHash("sha256").update(JSON.stringify([
    issue.file.replaceAll("\\", "/"), issue.code,
    stableMessage(issue.message), issue.sourceLine.trim(),
  ])).digest("hex");
}
export function compareTypeIssues(baseline: TypeIssue[], current: TypeIssue[]) {
  const allowance = new Map<string, number>();
  for (const issue of baseline) {
    const key = typeIssueKey(issue);
    allowance.set(key, (allowance.get(key) ?? 0) + 1);
  }
  const added: TypeIssue[] = [];
  for (const issue of current) {
    const key = typeIssueKey(issue), count = allowance.get(key) ?? 0;
    if (count > 0) allowance.set(key, count - 1);
    else added.push(issue);
  }
  return { added, resolvedCount: [...allowance.values()].reduce((a, b) => a + b, 0) };
}
