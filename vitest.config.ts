import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "src"),
      "@contracts": path.resolve(templateRoot, "contracts"),
      "@db": path.resolve(templateRoot, "db"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    include: ["api/**/*.test.ts", "api/**/*.spec.ts", "contracts/**/*.test.ts", "tests/quotePresentation.test.mjs", "tests/quote*.test.tsx"],
    // 真实中台联调用例依赖内网 172.16.1.17 与 .env 凭据，和 CI 口径保持一致不进默认门禁；
    // 需要时用 `pnpm test:real`（配置见 vitest.real.config.ts）显式运行。
    exclude: [...configDefaults.exclude, "**/*.real.test.ts"],
  },
});
