import path from "node:path";
import { defineConfig } from "vitest/config";
import { assertTestEnvironment } from "./tests/support/environment";

const root = import.meta.dirname;
// Fail before Vite creates a cache or application modules are evaluated.
const safe = assertTestEnvironment(process.env, root);
export default defineConfig({
  root,
  cacheDir: path.join(safe.root, "cache"),
  resolve: { alias: {
    "@": path.join(root, "src"),
    "@db": path.join(root, "db"),
    "@contracts": path.join(root, "contracts"),
  } },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    setupFiles: ["tests/support/setup.ts"],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
