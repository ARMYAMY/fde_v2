import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

if (process.cwd() !== "/scratch/workspace" || process.platform !== "linux") throw Error("Use the bounded offline CI container");
const files = ["api/routers/customer.ts", "api/routers/projectPlan.ts", "api/routers/projectMemoryAiProcedures.ts",
  "api/routers/knowledgeBase.ts", "api/services/knowledgeIndex.ts", "api/services/knowledgeQuery.ts"];
const originals = new Map(files.map(file => [file, fs.readFileSync(file)]));
const names = ["protecting raw transcripts", "hides old assigned", "honors confidential clearance", "ignores forged stage actors", "shares batch identity"];
const reportFile = path.join(process.env.FDE_TEST_ROOT, "baseline-assertions.json");
let result;
try {
  for (const file of files) fs.writeFileSync(file, fs.readFileSync(path.join("/regression-baseline", file)));
  result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.foundation.config.ts",
    "tests/integration/businessHardening.test.ts", "tests/integration/knowledgeAccess.test.ts", "-t", names.join("|"), "--reporter=json", `--outputFile=${reportFile}`],
    { env: process.env, stdio: "inherit", timeout: 120_000 });
} finally {
  for (const [file, bytes] of originals) fs.writeFileSync(file, bytes);
}
if (result.error || result.status !== 1 || !fs.existsSync(reportFile)) throw Error("Baseline did not produce expected assertion failures");
const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
const assertions = report.testResults.flatMap(suite => suite.assertionResults).filter(test => test.status !== "pending" && test.status !== "skipped");
const witnesses = names.map(name => {
  const test = assertions.find(test => test.fullName.includes(name));
  // An import, fixture or infrastructure error is never evidence of the old defect.
  const witnessed = test?.status === "failed" && test.failureMessages.some(message => message.includes("AssertionError"));
  return { name, witnessed: Boolean(witnessed) };
});
const passed = assertions.length === names.length && witnesses.every(test => test.witnessed);
fs.writeFileSync("/scratch/reports/regression-witness.json", JSON.stringify({ sourceCommit: "a262056042d6fff12d92ad3b95bccfff0bf01d44", passed, witnesses }), { flag: "wx" });
if (!passed) throw Error("Not all candidates reproduced as assertion failures against the production source snapshot");
console.log("REGRESSION_WITNESSES_CONFIRMED " + JSON.stringify(witnesses));
