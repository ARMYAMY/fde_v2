import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject, compareBaseline } from "./engine.mjs";

const root = process.cwd();
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (args.some(arg => !["--inspect", "--json"].includes(arg))) throw new Error("Usage: node scripts/architecture/check.mjs [--inspect] [--json]");
const rules = JSON.parse(fs.readFileSync(path.join(here, "rules.json"), "utf8"));
const analysis = analyzeProject({ root, rules });
if (args.includes("--inspect")) {
  // Read-only inspection never rewrites or approves a baseline and exits distinctly.
  console.log(JSON.stringify({ mode: "inspection-not-enforcement", ...analysis }, null, 2));
  process.exitCode = 2;
} else {
  const baseline = JSON.parse(fs.readFileSync(path.join(here, "baseline.json"), "utf8"));
  const comparison = compareBaseline(analysis, baseline, rules);
  if (args.includes("--json")) console.log(JSON.stringify({ ...analysis, ...comparison }, null, 2));
  else {
    console.log(`ARCHITECTURE status=${comparison.status} files=${analysis.sourceFiles} internalEdges=${analysis.internalEdges} new=${comparison.added.length} baseline=${comparison.matched} resolved=${comparison.resolved.length} dynamicReview=${analysis.dynamicReviews.length}`);
    for (const item of comparison.added) console.error(`NEW ${item.rule} ${item.source}:${item.line} -> ${item.target} (${item.kind})`);
    for (const item of comparison.resolved) console.error(`PRUNE_RESOLVED ${item.rule} ${item.source} -> ${item.target} (${item.kind})`);
  }
  if (comparison.added.length || comparison.resolved.length) process.exitCode = 1;
}
