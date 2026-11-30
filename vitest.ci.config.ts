import path from "node:path";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import foundation from "./vitest.foundation.config";

// One report from both existing regression and the new HTTP boundary tests.
export default mergeConfig(foundation, defineConfig({
  test: {
    include:["tests/unit/**/*.test.ts","tests/integration/**/*.test.ts","api/**/*.test.ts","api/**/*.spec.ts","contracts/**/*.test.ts","domain/**/*.test.ts"],
    exclude:[...configDefaults.exclude, "**/*.real.test.ts"],
    coverage: {
      provider:"v8",
      reportsDirectory:path.join(process.env.FDE_TEST_ROOT!,"coverage"),
      clean:false,
      reportOnFailure:true,
      reporter:["text", "json-summary", "html"],
      include:["api/**/*.ts","contracts/**/*.ts","domain/**/*.ts","db/repositories/**/*.ts"],
      exclude:["**/*.test.ts","**/*.spec.ts","api/smoke/**","api/boot.ts","api/workers/**"],
    },
  },
}));
