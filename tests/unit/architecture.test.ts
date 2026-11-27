import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  analyzeProject,
  compareBaseline,
  type ArchitectureAnalysis,
  type ArchitectureBaseline,
  type ArchitectureRule,
} from "../../scripts/architecture/engine.mjs";

function fixture(files: Record<string, string>, overrides: Partial<ArchitectureRule> = {}) {
  const parent = process.env.FDE_TEST_ROOT;
  if (!parent) throw new Error("Architecture fixtures require the isolated CI test environment");
  const root = fs.mkdtempSync(path.join(parent, "architecture-"));
  const config = JSON.stringify({
    compilerOptions: {
      module: "ESNext", moduleResolution: "bundler", baseUrl: ".", verbatimModuleSyntax: true,
      paths: { "@/*": ["src/*"], "@db/*": ["db/*"], "@contracts/*": ["contracts/*"] },
    },
    include: ["src", "api", "db", "contracts", "domain"],
  });
  for (const [name, content] of Object.entries({ "tsconfig.app.json": config, "tsconfig.server.json": config, ...files })) {
    const target = path.resolve(root, name);
    if (!target.startsWith(root + path.sep)) throw new Error("Fixture path escaped its run directory");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const rules: ArchitectureRule = {
    schemaVersion: 1, version: "test-v1",
    sourceRoots: ["src", "api", "db", "contracts", "domain"],
    browserEntries: files["src/main.tsx"] ? ["src/main.tsx"] : [],
    serverEntries: Object.keys(files).filter(name => name.startsWith("api/") && !/\.(test|spec)\./.test(name)),
    serverRoots: ["api", "db"], domainForbiddenRoots: ["api", "db", "src"],
    dataRoots: ["db", "api/queries", "api/repositories"], dataPackages: ["drizzle-orm", "better-sqlite3"],
    interfaceRoots: ["api/interfaces", "api/routers"], interfaceFiles: [],
    typeExceptions: [{ source: "src/main.tsx", target: "api/router.ts", reason: "Test public type boundary", issue: "#112" }],
    modules: [
      { id: "a", prefixes: ["api/application/a/"] },
      { id: "b", prefixes: ["api/application/b/"] },
      { id: "c", prefixes: ["api/application/c/"] },
    ], ...overrides,
  };
  return { root, rules, analyze: () => analyzeProject({ root, rules }) };
}

function frozen(analysis: ArchitectureAnalysis, rules: ArchitectureRule): ArchitectureBaseline {
  return {
    schemaVersion: 1, rulesVersion: rules.version, sourceCommit: "a".repeat(40),
    rulesSha256: createHash("sha256").update(JSON.stringify(rules)).digest("hex"),
    exceptions: analysis.violations.map(item => ({
      ...item, owner: "fixture maintainer", issue: "#112", removeWhen: "Dependency removed in reviewed change", reviewStatus: "fixture only",
    })),
  };
}

describe("architecture boundaries without importing application modules", () => {
  it("rejects domain persistence imports through both relative paths and aliases", () => {
    const f = fixture({
      "domain/project/access.ts": 'import { value } from "../../db/schema"; import { value as aliased } from "@db/schema"; export const result = value + aliased;',
      "db/schema.ts": "export const value = 1;",
    });
    const found = f.analyze().violations.filter(item => item.rule === "domain-boundary");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ source: "domain/project/access.ts", target: "db/schema.ts", kind: "runtime" });
  });

  it("allows pure domain computation but rejects Node facilities", () => {
    const pure = fixture({ "domain/project/access.ts": "export const allowed = (owner: number, actor: number) => owner === actor;" });
    expect(pure.analyze().violations).toEqual([]);
    const unsafe = fixture({ "domain/project/access.ts": 'import { readFileSync } from "node:fs"; export const read = readFileSync;' });
    expect(unsafe.analyze().violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "domain-boundary", target: "node:fs" })]));
  });

  it("keeps the exact AppRouter import-type boundary and blocks the same path as a value", () => {
    const shared = { "api/router.ts": "export type AppRouter = { name: string }; export const runtime = 1;" };
    const types = fixture({ ...shared, "src/main.tsx": 'import type { AppRouter } from "../api/router"; export type Client = AppRouter;' });
    expect(types.analyze().violations).toEqual([]);
    const values = fixture({ ...shared, "src/main.tsx": 'import { runtime } from "../api/router"; console.log(runtime);' });
    expect(values.analyze().violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "browser-server-runtime", target: "api/router.ts" })]));
  });

  it("does not treat inline type imports or exports as erased under verbatimModuleSyntax", () => {
    for (const statement of ['import { type AppRouter } from "../api/router";', 'export { type AppRouter } from "../api/router";']) {
      const f = fixture({ "api/router.ts": "export type AppRouter = { name: string };", "src/main.tsx": statement });
      expect(f.analyze().violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "browser-server-runtime", kind: "runtime" })]));
    }
  });

  it("allows explicit export-type without a runtime load", () => {
    const f = fixture({ "api/router.ts": "export type AppRouter = { name: string };", "src/main.tsx": 'export type { AppRouter } from "../api/router";' });
    expect(f.analyze().violations).toEqual([]);
  });

  it("follows a re-export chain to reject an indirect server dependency", () => {
    const f = fixture({
      "src/main.tsx": 'import { value } from "@contracts/bridge"; console.log(value);',
      "contracts/bridge.ts": 'export { value } from "../db/schema";',
      "db/schema.ts": "export const value = 1;",
    });
    expect(f.analyze().violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "browser-runtime-closure", source: "contracts/bridge.ts", target: "db/schema.ts" })]));
  });

  it("rejects a product import through executable code outside the analyzed roots", () => {
    const f = fixture({
      "src/main.tsx": 'import { value } from "../shared/bridge"; console.log(value);',
      "shared/bridge.ts": 'export { value } from "../api/secret";',
      "api/secret.ts": 'throw new Error("SERVER MUST NEVER EXECUTE"); export const value = 1;',
    });
    expect(f.analyze().violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "unsupported-source-import", source: "src/main.tsx", target: "shared/bridge.ts", kind: "runtime" })]));
  });

  it("rejects using an excluded test file as a product dependency bridge", () => {
    const f = fixture({
      "src/main.tsx": 'import { value } from "./helper.test"; console.log(value);',
      "src/helper.test.ts": 'export { value } from "../api/secret";',
      "api/secret.ts": 'throw new Error("SERVER MUST NEVER EXECUTE"); export const value = 1;',
    });
    expect(f.analyze().violations).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "unsupported-source-import", source: "src/main.tsx", target: "src/helper.test.ts", kind: "runtime" })]));
  });

  it("checks literal dynamic import and CommonJS require without executing either", () => {
    const f = fixture({
      "src/main.tsx": 'void import("../api/secret"); const value = require("../db/schema"); console.log(value);',
      "api/secret.ts": 'throw new Error("THIS MODULE MUST NEVER EXECUTE");',
      "db/schema.ts": 'throw new Error("THIS DATABASE MUST NEVER OPEN");',
    });
    expect(f.analyze().violations.filter(item => item.rule === "browser-server-runtime")).toHaveLength(2);
  });

  it("reports computed module expressions for review without logging their contents", () => {
    const f = fixture({ "api/core/loader.ts": 'const supplied = "sensitive-path-marker"; void import(supplied);' });
    const analysis = f.analyze();
    expect(analysis.dynamicReviews).toHaveLength(1);
    expect(analysis.dynamicReviews[0].target).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(analysis.dynamicReviews)).not.toContain("sensitive-path-marker");
    expect(analysis.violations[0].rule).toBe("computed-module-review");
  });

  it("checks new interfaces while permitting application-to-repository dependencies", () => {
    const f = fixture({
      "api/interfaces/project.ts": 'import { value } from "@db/repositories/project"; export const response = value;',
      "api/application/project/read.ts": 'import { value } from "@db/repositories/project"; export const result = value;',
      "db/repositories/project.ts": "export const value = 1;",
    });
    expect(f.analyze().violations).toEqual([expect.objectContaining({ rule: "interface-data-access", source: "api/interfaces/project.ts" })]);
  });

  it("detects business-module runtime cycles and does not count type-only edges as runtime", () => {
    const f = fixture({
      "api/application/a/read.ts": 'import { value } from "../b/read"; export const result = value;',
      "api/application/b/read.ts": 'import { result } from "../a/read"; export const value = result;',
    });
    expect(f.analyze().violations.filter(item => item.rule === "module-runtime-cycle")).toHaveLength(2);
    const types = fixture({
      "api/application/a/read.ts": 'import type { B } from "../b/read"; export type A = { b?: B };',
      "api/application/b/read.ts": 'import type { A } from "../a/read"; export type B = { a?: A };',
    });
    expect(types.analyze().violations).toEqual([]);
  });

  it("rejects a domain-contract type cycle separately", () => {
    const f = fixture({
      "domain/project/types.ts": 'import type { Input } from "../../contracts/project"; export type Project = { input?: Input };',
      "contracts/project.ts": 'import type { Project } from "../domain/project/types"; export type Input = { project?: Project };',
    });
    expect(f.analyze().violations.filter(item => item.rule === "pure-contract-cycle")).toHaveLength(2);
  });

  it("does not invent a cycle by combining unrelated browser and server directions", () => {
    const f = fixture({
      "src/main.tsx": 'import { a } from "./features/a/client"; console.log(a);',
      "src/features/a/client.ts": 'import { b } from "../b/client"; export const a = b;',
      "src/features/b/client.ts": "export const b = 1;",
      "api/application/b/read.ts": 'import { a } from "../a/read"; export const b = a;',
      "api/application/a/read.ts": "export const a = 1;",
    }, { modules: [
      { id: "a", prefixes: ["api/application/a/", "src/features/a/"] },
      { id: "b", prefixes: ["api/application/b/", "src/features/b/"] },
    ] });
    expect(f.analyze().violations).toEqual([]);
  });

  it("rejects replacing a known runtime module cycle with a different same-size cycle", () => {
    // Keep entry rules fixed: only the application dependency edges may change.
    const entry = { "api/entry.ts": 'import { a } from "./application/a/read"; export const result = a;' };
    const rules = { serverEntries: ["api/entry.ts"] };
    const old = fixture({
      ...entry,
      "api/application/a/read.ts": 'import { b } from "../b/read"; export const a = b;',
      "api/application/b/read.ts": 'import { a } from "../a/read"; export const b = a;',
    }, rules);
    const baseline = frozen(old.analyze(), old.rules);
    const changed = fixture({
      ...entry,
      "api/application/a/read.ts": 'import { c } from "../c/read"; export const a = c;',
      "api/application/c/read.ts": 'import { a } from "../a/read"; export const c = a;',
    }, rules);
    const result = compareBaseline(changed.analyze(), baseline, changed.rules);
    expect(result.status).toBe("failed");
    expect(result.added.filter(item => item.rule === "module-runtime-cycle")).toHaveLength(2);
    expect(result.resolved.filter(item => item.rule === "module-runtime-cycle")).toHaveLength(2);
  });

  it("keeps browser-only contracts out of the server runtime module graph", () => {
    const f = fixture({
      "src/main.tsx": 'import { value } from "../contracts/b/client"; console.log(value);',
      "contracts/b/client.ts": 'export { value } from "../a/client";',
      "contracts/a/client.ts": "export const value = 1;",
      "api/application/a/read.ts": 'import { value } from "../b/read"; export const result = value;',
      "api/application/b/read.ts": "export const value = 1;",
    }, { modules: [
      { id: "a", prefixes: ["api/application/a/", "contracts/a/"] },
      { id: "b", prefixes: ["api/application/b/", "contracts/b/"] },
    ] });
    expect(f.analyze().violations).toEqual([]);
    expect(f.analyze().serverReachableFiles).toBe(2);
    expect(f.analyze().browserReachableFiles).toBe(3);
  });

  it("resolves normal CSS assets and excludes actual test sources from product policy", () => {
    const f = fixture({
      "src/main.tsx": 'import "./style.css"; export const ready = true;',
      "src/style.css": "body { color: black; }",
      "api/project.test.ts": 'import { db } from "../db/schema";',
      "tests/integration/fixture.ts": 'import { db } from "../../db/schema";',
      "db/schema.ts": "export const db = 1;",
    });
    expect(f.analyze().violations).toEqual([]);
    expect(f.analyze().sourceFiles).toBe(2);
  });

  it("fails an unresolved local module instead of skipping its dependency", () => {
    const f = fixture({ "api/application/project/read.ts": 'import { value } from "@db/missing"; export const result = value;' });
    expect(f.analyze().violations).toEqual([expect.objectContaining({ rule: "unresolved-local-module", target: "unresolved:@db/missing" })]);
  });

  it("fails if a declared browser entry vanishes", () => {
    const f = fixture({ "domain/project/access.ts": "export const allowed = true;" }, { browserEntries: ["src/missing.tsx"] });
    expect(() => f.analyze()).toThrow("Declared browser entry is missing");
  });

  it("compares exact baseline edges so a same-count replacement cannot pass", () => {
    const old = fixture({ "api/interfaces/read.ts": 'export { value } from "../../db/old";', "db/old.ts": "export const value = 1;" });
    const baseline = frozen(old.analyze(), old.rules);
    expect(compareBaseline(old.analyze(), baseline, old.rules).status).toBe("passed-with-explicit-baseline");
    const changed = fixture({ "api/interfaces/read.ts": 'export { value } from "../../db/new";', "db/new.ts": "export const value = 1;" });
    const result = compareBaseline(changed.analyze(), baseline, changed.rules);
    expect(result.status).toBe("failed");
    expect(result.added).toHaveLength(1);
    expect(result.resolved).toHaveLength(1);
  });

  it("requires resolved exceptions to be pruned so a removed violation cannot silently return", () => {
    const old = fixture({ "api/interfaces/read.ts": 'export { value } from "../../db/old";', "db/old.ts": "export const value = 1;" });
    const baseline = frozen(old.analyze(), old.rules);
    const fixed = fixture({ "api/interfaces/read.ts": "export const value = 1;" });
    const result = compareBaseline(fixed.analyze(), baseline, fixed.rules);
    expect(result.status).toBe("failed");
    expect(result.added).toHaveLength(0);
    expect(result.resolved).toHaveLength(1);
  });

  it("rejects rule drift and incomplete waiver metadata", () => {
    const f = fixture({ "api/interfaces/read.ts": 'export { value } from "../../db/old";', "db/old.ts": "export const value = 1;" });
    const analysis = f.analyze(), baseline = frozen(analysis, f.rules);
    expect(() => compareBaseline(analysis, baseline, { ...f.rules, dataRoots: [] })).toThrow("rules changed");
    baseline.exceptions[0].owner = "";
    expect(() => compareBaseline(analysis, baseline, f.rules)).toThrow("Incomplete architecture exception metadata");
  });
});
