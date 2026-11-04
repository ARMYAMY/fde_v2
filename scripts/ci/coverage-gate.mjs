import fs from "node:fs";
import path from "node:path";
if(process.cwd()!=="/scratch/workspace" || process.env.NODE_ENV!=="test")throw Error("Use the isolated test runner");
const report=JSON.parse(fs.readFileSync(path.join(process.env.FDE_TEST_ROOT,"coverage","coverage-summary.json"),"utf8"));
const policy=JSON.parse(fs.readFileSync("tests/coverage-baseline.json","utf8"));
function check(label,metrics,minimums) {
  if(!metrics)throw Error(`Coverage missing: ${label}`);
  for(const [name,minimum] of Object.entries(minimums)) {
    const actual=metrics[name]?.pct;
    if(!Number.isFinite(actual) || actual<minimum)throw Error(`Coverage below baseline: ${label} ${name} ${actual} < ${minimum}`);
  }
  console.log(`COVERAGE_GATE_PASSED ${label}`);
}
check("API and contracts",report.total,policy.global);
for(const [name,minimums] of Object.entries(policy.files)) {
  const matches=Object.keys(report).filter(key=>key.replaceAll("\\","/").endsWith(`/${name}`));
  if(matches.length!==1)throw Error(`Required coverage file missing or ambiguous: ${name}`);
  check(name,report[matches[0]],minimums);
}
