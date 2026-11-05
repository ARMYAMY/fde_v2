import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { runBoundedProcess } from "./bounded-process.ts";

// tmpfs disappears when the container exits. Export only bounded reports
// through stdout; the host validates the frames after docker run has finished.
const exportedReports = new Set();
function exportReports() {
  for(const name of ["coverage-summary.json","browser-results.json","frontend-type-report.json","project-parity-review.json"]) {
    if(exportedReports.has(name))continue;
    const filename=path.join("/scratch/reports",name);
    if(!fs.existsSync(filename))continue;
    let fd;
    try {
      const dir=fs.lstatSync("/scratch/reports");
      if(!dir.isDirectory() || dir.isSymbolicLink())throw Error("Unsafe report directory");
      fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      const before=fs.fstatSync(fd);
      if(!before.isFile() || before.nlink!==1 || before.size>2*1024*1024)throw Error("Unsafe report file");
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
      const encoded=data.toString("base64");
      const frames=[`FDE_REPORT_BEGIN ${name} ${data.length} ${createHash("sha256").update(data).digest("hex")}\n`];
      for(let offset=0,index=0;offset<encoded.length;offset+=2048,index++)frames.push(`FDE_REPORT_PART ${name} ${index} ${encoded.slice(offset,offset+2048)}\n`);
      frames.push(`FDE_REPORT_END ${name} ${Math.ceil(encoded.length/2048)}\n`);
      const deadline=Date.now()+10_000;
      for(const line of frames) {
        const frame=Buffer.from(line);
        let written=0;
        while(written<frame.length) {
          try {written+=fs.writeSync(1,frame,written,frame.length-written);}
          catch(error) {
            if(error.code!=="EAGAIN" || Date.now()>deadline)throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
          }
        }
      }
      exportedReports.add(name);
    } catch {
      console.error(`REPORT_EXPORT_FAILED ${name}`);process.exitCode=1;
    } finally {if(fd!==undefined)fs.closeSync(fd);}
  }
}
process.on("exit",exportReports);

if (process.platform !== "linux" || process.cwd() !== "/scratch/workspace")
  throw new Error("Run only inside the configured hosted offline container");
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
async function check(name,args,env,command=process.execPath) {
  console.log(`CHECK_START ${name}`);
  try {
    const result=await runBoundedProcess(command,args,{
      env,timeoutMs:240_000,
      onEvent:(event,elapsedMs)=>console.log(`CHECK_STATE ${JSON.stringify({name,event,elapsedMs})}`),
    });
    if(result.timedOut || result.code!==0) {
      console.error(`CHECK_FAILED ${name} ${JSON.stringify(result)}`);
      throw Error(`${name} exited ${result.code ?? result.signal}; timedOut=${result.timedOut}`);
    }
    console.log(`CHECK_PASSED ${name}`);
  } finally {
    exportReports();
  }
}
fs.mkdirSync("/scratch/reports");
const env=testEnvironment();
await check("bounded report transport",["scripts/ci/test_report_frames.py"],env,"python3");
await check("frontend type regression baseline",["scripts/ci/frontend-type-gate.mjs"],env);
try {
  await check("test types",["node_modules/typescript/bin/tsc","-p","tsconfig.tests.json"],env);
  await check("unit HTTP migrations and coverage",["node_modules/vitest/vitest.mjs","run","--config","vitest.ci.config.ts","--coverage"],env);
  await check("critical coverage baseline",["scripts/ci/coverage-gate.mjs"],env);
} finally {
  const summary=path.join(env.FDE_TEST_ROOT,"coverage","coverage-summary.json");
  if(fs.existsSync(summary)) {
    fs.copyFileSync(summary,"/scratch/reports/coverage-summary.json",fs.constants.COPYFILE_EXCL);
    console.log(`FDE_COVERAGE_TOTAL ${JSON.stringify(JSON.parse(fs.readFileSync(summary,"utf8")).total)}`);
    exportReports();
  }
}
const browserEnv=testEnvironment({
  FEATURE_PROJECT_DOCUMENT_PARSE:"true",
  FEATURE_PROJECT_UI_V2:"true",FEATURE_PROJECT_TIMELINE_DIGEST:"true",
  FEATURE_PROJECT_MEMORY_AI:"true",FEATURE_PROJECT_AI_ORGANIZER:"true",
  PROJECT_MEMORY_AI_AUDIENCE:"owners",FEATURE_PROJECT_DELIVERY:"true",
});
await check("real frontend build",["node_modules/vite/bin/vite.js","build","--mode","test","--outDir","/scratch/browser-public","--emptyOutDir","false"],browserEnv);
await check("prepare isolated browser server",["scripts/ci/build-browser-server.mjs"],browserEnv);
await check("browser project workflows",["node_modules/@playwright/test/cli.js","test","--config","playwright.config.ts"],browserEnv);
console.log("All configured checks passed; no production deployment was performed.");
