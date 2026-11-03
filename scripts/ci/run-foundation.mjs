import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

if (process.platform !== "linux" || process.cwd() !== "/scratch/workspace")
  throw new Error("Run only inside the configured hosted offline container");
const runId = randomUUID();
const root = path.join(process.cwd(), ".local", "test-runs", runId);
fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(path.join(root, "files"));
fs.mkdirSync(path.join(root, "tmp"));
fs.writeFileSync(path.join(root, "run.json"), JSON.stringify({runId,purpose:"fde-test-fixtures-only"}), {flag:"wx"});
fs.writeFileSync(path.join(root, "test.env"), "# FDE fixture environment only", {flag:"wx"});

// Child processes receive no runner credentials, ambient .env, or provider key.
const env = {
  PATH:"/usr/local/bin:/usr/bin:/bin", HOME:"/scratch/home",
  NODE_ENV:"test", FDE_TEST_RUN_ID:runId, FDE_TEST_ROOT:root,
  DATABASE_PATH:path.join(root,"fixture.sqlite"),
  PROJECT_FILE_ROOT:path.join(root,"files"),
  DOTENV_CONFIG_PATH:path.join(root,"test.env"),
  TEMP:path.join(root,"tmp"), TMP:path.join(root,"tmp"), TMPDIR:path.join(root,"tmp"),
  APP_SECRET:"test-only-foundation-explicit-key-123456789",
  LLM_MOCK:"1", LLM_BASE_URL:"http://127.0.0.1:1", GITHUB_API_BASE_URL:"http://127.0.0.1:1",
  VISIT_AI_ANALYSIS_ENABLED:"false", FEATURE_PROJECT_SPACE:"true",
  FEATURE_PROJECT_MEMORY_WRITE:"true", FEATURE_PROJECT_PLAN:"true",
  FEATURE_PROJECT_AI_ORGANIZER:"false", FEATURE_PROJECT_MEMORY_AI:"false",
  FEATURE_PROJECT_DOCUMENT_PARSE:"false", FEATURE_PROJECT_DELIVERY:"false",
  FEATURE_PROJECT_MEMORY_WORKER:"false", FEATURE_PROJECT_GITHUB_SYNC:"false",
  FEATURE_PROJECT_MEMORY_SEARCH:"false", FEATURE_LEGACY_ASSIGNMENT:"false",
};
const checks = [
  ["test types",["node_modules/typescript/bin/tsc","-p","tsconfig.tests.json"]],
  ["foundation HTTP and guards",["node_modules/vitest/vitest.mjs","run","--config","vitest.foundation.config.ts"]],
  ["existing regression",["node_modules/vitest/vitest.mjs","run","--maxWorkers=1","--no-file-parallelism"]],
];
for (const [name,args] of checks) {
  console.log(`CHECK_START ${name}`);
  const result=spawnSync(process.execPath,args,{env,stdio:"inherit",timeout:180_000});
  if(result.error || result.status!==0) {
    console.error(`CHECK_FAILED ${name}`);
    process.exit(result.status || 1);
  }
  console.log(`CHECK_PASSED ${name}`);
}
console.log("All configured checks passed; no production deployment was performed.");
