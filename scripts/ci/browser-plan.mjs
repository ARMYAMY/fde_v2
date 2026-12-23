import assert from "node:assert/strict";

// Each expression matches only a spec filename. Never turn PR paths into CLI arguments.
const core = "page-open|page-release|workbench-navigation|project-create|knowledge-pack-return";
const project = "projects|project-organizer-upload|export-[^/]+|project-architecture";
const modules = {
  customer: "customer-[^/]+|existing-customer-prefill|knowledge-pack-[^/]+|multiple-transcripts|resume-visit-materials|visit-materials|ai-settings",
  risk: project + "|risk-[^/]+",
  plan: project + "|task-[^/]+|requirement-[^/]+",
  library: project + "|library-[^/]+",
};

export function browserFilter(scope) {
  if (scope === "full") return [];
  if (!Object.hasOwn(modules, scope)) throw Error("Unknown browser scope");
  return ["(?:^|/)(?:" + core + "|" + modules[scope] + ")\\.spec\\.ts$"];
}

// Playwright IDs include the file, project and full title (including viewport).
// Compare actual results to discovery, even when two shards have the same count.
export function caseIds(report, filter) {
  const ids = [];
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      if (filter && !filter.test(spec.file)) continue;
      assert.ok(spec.id && spec.tests.length === 1, "Expected one browser project per spec");
      ids.push(spec.id);
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  visit(report);
  assert.ok(ids.length && ids.length === new Set(ids).size, "Empty or duplicate browser cases");
  return ids.sort();
}

export function shardPlan(inventory, first, scope, shard) {
  assert.ok(shard === "1" || shard === "2", "Expected browser shard 1 or 2");
  const [pattern] = browserFilter(scope);
  const selected = caseIds(inventory, pattern && new RegExp(pattern));
  const firstIds = caseIds(first);
  const assigned = new Set(firstIds);
  const secondIds = selected.filter(id => !assigned.has(id));
  assert.ok(secondIds.length && firstIds.length + secondIds.length === selected.length,
    "Invalid browser partition");
  return { scope, shard, selected: selected.length, expected: shard === "1" ? firstIds : secondIds };
}

export function verifyCases(plan, report) {
  assert.deepEqual(caseIds(report), plan.expected, "Browser cases differ from planned IDs");
  assert.equal(report.stats.expected, plan.expected.length, "Incomplete browser results");
  assert.ok(!report.errors?.length, "Browser runner reported errors");
}
