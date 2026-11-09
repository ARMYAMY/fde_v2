import path from "node:path";
import { defineConfig } from "@playwright/test";
import { assertTestEnvironment } from "./tests/support/environment";

const safe=assertTestEnvironment(process.env,process.cwd());
export default defineConfig({
  testDir:"./tests/e2e",fullyParallel:false,workers:1,retries:0,forbidOnly:true,
  timeout:45_000,expect:{timeout:10_000},
  outputDir:path.join(safe.root,"browser-output"),
  reporter:[["list"],["json",{outputFile:"/scratch/reports/browser-results.json"}]],
  use:{baseURL:"http://127.0.0.1:4197",browserName:"chromium",headless:true,viewport:{width:1440,height:1000},serviceWorkers:"block",trace:"off",screenshot:"off",video:"off"},
  webServer:[{command:"node .local/e2e-tools/server.mjs",url:"http://127.0.0.1:4197/api/trpc/ping",reuseExistingServer:false,timeout:30_000,gracefulShutdown:{signal:"SIGTERM",timeout:5000}},
    {command:"caddy run --config deploy/https/Caddyfile",url:"https://127.0.0.1:18890/api/trpc/ping",ignoreHTTPSErrors:true,reuseExistingServer:false,timeout:30000,gracefulShutdown:{signal:"SIGTERM",timeout:5000},
     env:{FDE_PUBLIC_IP:"127.0.0.1",FDE_HTTPS_PORT:"18890",FDE_APP_PORT:"4197",FDE_GATEWAY_MODE:"live",FDE_TLS_CONFIG:"tls-internal.caddy",FDE_ADMIN_SOCKET:"/scratch/review-browser.sock",XDG_DATA_HOME:"/scratch/review-browser-data",XDG_CONFIG_HOME:"/scratch/review-browser-config"}}],
});
