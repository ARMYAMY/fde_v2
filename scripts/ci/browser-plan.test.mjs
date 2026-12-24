import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { browserFilter, caseIds, shardPlan, verifyCases } from "./browser-plan.mjs";

const files = readdirSync(new URL("../../tests/e2e/", import.meta.url)).filter(file => file.endsWith(".spec.ts"));
for (const [scope, required, unrelated] of [
  ["customer", ["customer-master", "existing-customer-prefill", "knowledge-pack-review", "visit-materials"], "library-download"],
  ["risk", ["projects", "risk-editing", "risk-images", "export-zip"], "task-dates"],
  ["plan", ["projects", "requirement-order", "task-deletion", "task-requirements"], "library-batch"],
  ["library", ["projects", "project-architecture", "library-original", "library-preview-access"], "risk-editing"],
]) {
  test(scope + " keeps core and related real spec files", () => {
    const pattern = new RegExp(browserFilter(scope)[0]);
    const selected = files.filter(file => pattern.test("/scratch/workspace/tests/e2e/" + file));
    for (const name of [...required, "page-open", "page-release", "workbench-navigation", "project-create", "knowledge-pack-return"])
      assert.ok(selected.includes(name + ".spec.ts"), name);
    assert.ok(!selected.includes(unrelated + ".spec.ts"));
    assert.ok(!selected.includes("material-workflow.spec.ts"));
  });
}

function report(...ids) {
  return {
    suites: [{suites: [{specs: ids.map(id => ({id, file:id.split(":")[0] + ".spec.ts", tests:[{}]}))}]}],
    stats: {expected:ids.length},
  };
}

test("exact disjoint shards retain all widths and reject missing or duplicate cases", () => {
  const inventory = report("page-open", "risk-editing:390", "risk-editing:1440", "customer-master");
  const first = report("page-open");
  const one = shardPlan(inventory, first, "risk", "1");
  const two = shardPlan(inventory, first, "risk", "2");
  verifyCases(one, first);
  verifyCases(two, report("risk-editing:1440", "risk-editing:390"));
  assert.equal(two.selected, 3);
  assert.equal(shardPlan(inventory, first, "full", "2").selected, 4);
  assert.deepEqual(browserFilter("full"), []);
  assert.throws(() => verifyCases(two, report("risk-editing:390")));
  assert.throws(() => verifyCases(two, report("risk-editing:390", "customer-master")));
  assert.throws(() => caseIds(report("a", "a")));
  assert.throws(() => shardPlan(inventory, report("customer-master"), "risk", "1"));
  assert.throws(() => shardPlan(inventory, inventory, "full", "2"));
  assert.throws(() => shardPlan(inventory, first, "risk", "0"));
  assert.throws(() => browserFilter(".*"));
  assert.throws(() => browserFilter("constructor"));
});
