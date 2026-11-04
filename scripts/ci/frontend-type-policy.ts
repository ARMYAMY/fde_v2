import { createHash } from "node:crypto";

export type TypeIssue = { file: string; code: number; message: string; sourceLine: string };
export function typeIssueKey(issue: TypeIssue) {
  return createHash("sha256").update(JSON.stringify([
    issue.file.replaceAll("\\", "/"), issue.code,
    issue.message.replace(/\s+/g, " ").trim(), issue.sourceLine.trim(),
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
