import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

// Separate fixture process/database: enabling the actual visit worker must not
// change the existing browser suite's legacy feature-flag expectations.
export default defineConfig({ ...config,
  testMatch: "**/material-workflow.spec.ts", testIgnore: [],
  reporter: [["list"], ["json", { outputFile: "/scratch/reports/material-results.json" }]],
  webServer: { command: "node .local/e2e-tools/material-server.mjs", url: "http://127.0.0.1:4197/api/trpc/ping",
    reuseExistingServer: false, timeout: 30_000, gracefulShutdown: { signal: "SIGTERM", timeout: 5000 } },
});
