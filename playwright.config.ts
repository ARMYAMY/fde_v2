import path from "node:path";
import { defineConfig } from "@playwright/test";
import { assertTestEnvironment } from "./tests/support/environment";

const safe=assertTestEnvironment(process.env,process.cwd());
export default defineConfig({
  testDir:"./tests/e2e",fullyParallel:false,workers:1,retries:0,forbidOnly:true,
  testIgnore:"**/material-workflow.spec.ts",
  timeout:45_000,expect:{timeout:10_000},
  outputDir:path.join(safe.root,"browser-output"),
  reporter:[["list"],["json",{outputFile:"/scratch/reports/browser-results.json"}],["./scripts/ci/browser-report.mjs"]],
  use:{baseURL:"http://127.0.0.1:4197",browserName:"chromium",headless:true,viewport:{width:1440,height:1000},serviceWorkers:"block",trace:"off",screenshot:"off",video:"off"},
  webServer:{command:"node .local/e2e-tools/server.mjs",url:"http://127.0.0.1:4197/api/trpc/ping",reuseExistingServer:false,timeout:30_000,gracefulShutdown:{signal:"SIGTERM",timeout:5000}},
});
