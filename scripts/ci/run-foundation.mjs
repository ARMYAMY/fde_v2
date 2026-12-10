import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendMaterialBrowserReport } from "./material-browser-report.mjs";

// tmpfs disappears when the container exits. Export only bounded reports
// through stdout; the host validates the frames after docker run has finished.
process.on("exit",()=>{
  for(const name of ["coverage-summary.json","browser-results.json","frontend-type-report.json"]) {
    const filename=path.join("/scratch/reports",name);
    if(!fs.existsSync(filename))continue;
    let fd, reportSize;
    try {
      const dir=fs.lstatSync("/scratch/reports");
      if(!dir.isDirectory() || dir.isSymbolicLink())throw Error("Unsafe report directory");
      fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      const before=fs.fstatSync(fd);
      reportSize=before.size;
      const maxBytes=(name==="browser-results.json" ? 4 : 2)*1024*1024;
      console.log(`FDE_REPORT_SIZE ${JSON.stringify({name,bytes:before.size,maxBytes})}`);
      if(!before.isFile() || before.nlink!==1)throw Error("Unsafe report file");
      if(before.size>maxBytes)throw Error("Report exceeds bounded size limit");
      const data=Buffer.alloc(before.size);
      let offset=0;
      while(offset<data.length) {
        const count=fs.readSync(fd,data,offset,data.length-offset,offset);
        if(!count)throw Error("Report shortened while reading");
        offset+=count;
      }
      if(fs.readSync(fd,Buffer.alloc(1),0,1,before.size))throw Error("Report grew while reading");
      const after=fs.fstatSync(fd);
      if(data.length!==before.size || after.size!==before.size || after.ino!==before.ino || after.mtimeMs!==before.mtimeMs)throw Error("Report changed while reading");
      JSON.parse(data.toString("utf8"));
      const frame=Buffer.from(`FDE_REPORT ${name} ${data.toString("base64")}\n`);
      let written=0;
      const deadline=Date.now()+10_000;
      while(written<frame.length) {
        try {written+=fs.writeSync(1,frame,written,frame.length-written);}
        catch(error) {
          if(error.code!=="EAGAIN" || Date.now()>deadline)throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
        }
      }
    } catch(error) {
      console.error(`REPORT_EXPORT_FAILED ${name} bytes=${reportSize ?? "unknown"} code=${error.code ?? "INVALID_REPORT"} reason=${String(error.message).slice(0,200)}`);process.exitCode=1;
    } finally {if(fd!==undefined)fs.closeSync(fd);}
  }
});

if (process.platform !== "linux" || process.cwd() !== "/scratch/workspace")
  throw new Error("Run only inside the configured hosted offline container");
const lane = process.env.FDE_CI_LANE;
if (!["all", "backend", "quality", "browser"].includes(lane)) throw new Error("Explicit CI lane required");
function testEnvironment(extra = {}) {
  const runId = randomUUID();
  const root = path.join(process.cwd(), ".local", "test-runs", runId);
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, "files"));
  fs.mkdirSync(path.join(root, "tmp"));
  fs.writeFileSync(path.join(root, "run.json"), JSON.stringify({runId,purpose:"fde-test-fixtures-only"}), {flag:"wx"});
  fs.writeFileSync(path.join(root, "test.env"), "# FDE fixture environment only", {flag:"wx"});

// Child processes receive no runner credentials, ambient .env, or provider key.
  return {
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
  PLAYWRIGHT_BROWSERS_PATH:"/browsers", XDG_CACHE_HOME:path.join(root,"cache"),
  ...extra,
  };
}
function check(name,args,env,timeoutMs = 240_000) {
  const started = performance.now();
  console.log(`CHECK_START ${name}`);
  const result=spawnSync(process.execPath,args,{env,stdio:"inherit",timeout:timeoutMs});
  console.log(`FDE_CHECK_TIMING ${JSON.stringify({lane,name,elapsedSeconds:Math.round((performance.now()-started)/10)/100,status:result.status,signal:result.signal})}`);
  if(result.error || result.status!==0) {
    console.error(`CHECK_FAILED ${name}`);
    throw result.error ?? Error(`${name} exited ${result.status ?? result.signal}`);
  }
  console.log(`CHECK_PASSED ${name}`);
}
fs.mkdirSync("/scratch/reports");
const env=testEnvironment();
if (["all", "quality"].includes(lane)) {
  check("frontend type regression baseline",["scripts/ci/frontend-type-gate.mjs"],env);
  check("frontend components",["node_modules/vitest/vitest.mjs","run","--config","vitest.ui.config.ts"],env);
  check("lint",["node_modules/eslint/bin/eslint.js","."],env);
}
if (["all", "backend"].includes(lane)) {
  check("architecture boundaries",["scripts/architecture/check.mjs"],env);
  try {
    check("test types",["node_modules/typescript/bin/tsc","-p","tsconfig.tests.json"],env);
    // Full serial backend suite and coverage need a separate hosted-runner budget.
    check("unit HTTP migrations and coverage",["node_modules/vitest/vitest.mjs","run","--config","vitest.ci.config.ts","--coverage"],env,480_000);
    check("critical coverage baseline",["scripts/ci/coverage-gate.mjs"],env);
  } finally {
    const summary=path.join(env.FDE_TEST_ROOT,"coverage","coverage-summary.json");
    if(fs.existsSync(summary)) {
      fs.copyFileSync(summary,"/scratch/reports/coverage-summary.json",fs.constants.COPYFILE_EXCL);
      console.log(`FDE_COVERAGE_TOTAL ${JSON.stringify(JSON.parse(fs.readFileSync(summary,"utf8")).total)}`);
    }
  }
}
if (["all", "browser"].includes(lane)) {
  const browserEnv=testEnvironment({
    FEATURE_OPENJIUWEN_KB:"false",
    FEATURE_PROJECT_DOCUMENT_PARSE:"true",
    FEATURE_PROJECT_UI_V2:"true",FEATURE_PROJECT_TIMELINE_DIGEST:"true",
    FEATURE_PROJECT_MEMORY_AI:"true",FEATURE_PROJECT_AI_ORGANIZER:"true",
    PROJECT_MEMORY_AI_AUDIENCE:"owners",FEATURE_PROJECT_DELIVERY:"true",
  });
  check("real frontend build",["node_modules/vite/bin/vite.js","build","--mode","production","--outDir","/scratch/browser-public","--emptyOutDir","false"],{...browserEnv, NODE_ENV:"production"});
  check("prepare isolated browser server",["scripts/ci/build-browser-server.mjs"],browserEnv);
  // The full serial browser suite outgrew the generic four-minute budget.
  // Keep individual test deadlines and the outer container deadline unchanged.
  // Preserve the reviewed-in-flight #280 suite budget as this shared file is coordinated.
  check("browser project workflows",["node_modules/@playwright/test/cli.js","test","--config","playwright.config.ts"],browserEnv,600_000);
  const materialEnv = testEnvironment({
    FEATURE_OPENJIUWEN_KB:"false", FEATURE_PROJECT_UI_V2:"true",
  });
  try {
    check("registered material real queue workflows",["node_modules/@playwright/test/cli.js","test","--config","playwright.material.config.ts"],materialEnv,120_000);
  } finally {
    appendMaterialBrowserReport("/scratch/reports/browser-results.json", "/scratch/reports/material-results.json",
      "/vm-fixture/browser-evidence", path.join(materialEnv.FDE_TEST_ROOT, "browser-output"));
  }
}
console.log(`FDE_LANE_PASSED ${lane}`);
