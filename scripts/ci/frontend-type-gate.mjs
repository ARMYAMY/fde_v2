import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { compareTypeIssues } from "./frontend-type-policy.ts";

const commit = "45c5d2c4662f810b6189870608a146dbcfae14fe";
const currentRoot = process.cwd(), baselineRoot = "/scratch/type-baseline";
if (currentRoot !== "/scratch/workspace" || process.platform !== "linux" ||
    fs.readFileSync("/type-baseline-source/approved-commit.txt", "utf8").trim() !== commit)
  throw new Error("Frontend baseline must be the approved immutable source snapshot");
for (const name of ["tsconfig.json", "tsconfig.app.json", "pnpm-lock.yaml"]) {
  if (!fs.readFileSync(path.join(currentRoot, name)).equals(fs.readFileSync(path.join(baselineRoot, name))))
    throw new Error(`${name} changed: review and re-establish the approved type baseline explicitly`);
}
function diagnose(root) {
  const configFile = ts.readConfigFile(path.join(root, "tsconfig.app.json"), ts.sys.readFile);
  if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
  if (config.errors.length || !config.fileNames.length) throw new Error("Invalid frontend compiler configuration");
  const program = ts.createProgram({ rootNames: config.fileNames, options: config.options });
  const issues = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error).map(d => {
    const file = d.file ? path.relative(root, d.file.fileName).replaceAll("\\", "/") : "<compiler>";
    if (file.startsWith("../")) throw new Error("Diagnostic escaped the source snapshot");
    const location = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
    const sourceLine = location ? d.file.text.split(/\r?\n/)[location.line] ?? "" : "";
    return {
      file, code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n").replaceAll(root, "<workspace>"),
      sourceLine,
    };
  });
  if (issues.length > 1000) throw new Error("Frontend diagnostics exceeded the report limit");
  return issues;
}
const baseline = diagnose(baselineRoot), current = diagnose(currentRoot);
if (baseline.length !== 0) throw new Error("The approved frontend baseline must have zero type errors");
const comparison = compareTypeIssues(baseline, current);
const report = { baselineCommit: commit, compiler: ts.version, baselineCount: baseline.length,
  currentCount: current.length, newCount: comparison.added.length, resolvedCount: comparison.resolvedCount,
  status: comparison.added.length ? "failed" : "passed", baseline, current, newIssues: comparison.added };
fs.writeFileSync("/scratch/reports/frontend-type-report.json", JSON.stringify(report), { flag: "wx" });
console.log(`FRONTEND_TYPES baseline=${baseline.length} current=${current.length} new=${comparison.added.length} resolved=${comparison.resolvedCount}`);
if (comparison.added.length) {
  for (const issue of comparison.added) console.error(`NEW_FRONTEND_TYPE_ERROR ${issue.file} TS${issue.code}: ${issue.message}`);
  throw new Error("Frontend type regressions are not allowed");
}
console.log("Frontend types match the approved zero-error baseline.");
