import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assertTestEnvironment } from "../support/environment";

function fixture() {
  // All files are retained inside the validated run; no cleanup/delete scripts.
  const workspace = path.join(process.env.FDE_TEST_ROOT!, "guard-fixtures", randomUUID());
  const runId = randomUUID();
  const root = path.join(workspace, ".local", "test-runs", runId);
  fs.mkdirSync(path.join(root, "files"), { recursive: true });
  fs.mkdirSync(path.join(root, "tmp"));
  fs.writeFileSync(path.join(root, "run.json"), JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }), {flag:"wx"});
  fs.writeFileSync(path.join(root, "test.env"), "# FDE fixture environment only", {flag:"wx"});
  const env: Record<string,string|undefined> = {
    NODE_ENV: "test", FDE_TEST_RUN_ID: runId, FDE_TEST_ROOT: root,
    DATABASE_PATH: path.join(root, "fixture.sqlite"), PROJECT_FILE_ROOT: path.join(root,"files"),
    DOTENV_CONFIG_PATH: path.join(root,"test.env"), TEMP: path.join(root,"tmp"), TMP: path.join(root,"tmp"),
    APP_SECRET: "test-only-foundation-secret-explicit-123456789", LLM_MOCK: "1",
    LLM_BASE_URL: "http://127.0.0.1:1", GITHUB_API_BASE_URL: "http://127.0.0.1:1",
    VISIT_AI_ANALYSIS_ENABLED: "false", FEATURE_PROJECT_MEMORY_WORKER: "false",
    FEATURE_PROJECT_GITHUB_SYNC: "false", FEATURE_PROJECT_MEMORY_SEARCH: "false",
  };
  return { workspace, root, env };
}

describe("foundation environment guard", () => {
  it("accepts only marked fixture paths", () => {
    const f=fixture(); expect(assertTestEnvironment(f.env,f.workspace).root).toBe(f.root);
  });
  it.each([
    ["DATABASE_PATH","/root/fde-app-dev/fde_training.db"],
    ["DATABASE_PATH","fde_training.db"],
    ["PROJECT_FILE_ROOT","/root/fde-app-dev/project-files"],
    ["LLM_API_KEY","forbidden-test-value"],
    ["GITHUB_READ_TOKEN","forbidden-test-value"],
    ["LLM_BASE_URL","https://token.sensetime.com/api"],
    ["FEATURE_PROJECT_MEMORY_WORKER","true"],
    ["NODE_ENV","production"],
    ["NODE_OPTIONS","--require=unexpected.cjs"],
    ["APP_SECRET","short"],
    ["FDE_TEST_RUN_ID","../../outside"],
  ])("rejects unsafe %s before application imports", (key,value) => {
    const f=fixture(); f.env[key]=value;
    expect(()=>assertTestEnvironment(f.env,f.workspace)).toThrow("TEST_ENVIRONMENT_REFUSED");
  });
  it("rejects non-matching ownership and dotenv contents", () => {
    const f=fixture();
    fs.writeFileSync(path.join(f.root,"run.json"),JSON.stringify({runId:"wrong",purpose:"fde-test-fixtures-only"}));
    expect(()=>assertTestEnvironment(f.env,f.workspace)).toThrow("run marker");
    const other=fixture();
    fs.writeFileSync(path.join(other.root,"test.env"),"LLM_API_KEY=forbidden-test-value");
    expect(()=>assertTestEnvironment(other.env,other.workspace)).toThrow("fixture comment");
  });
});
