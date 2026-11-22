import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

/**
 * 前端组件回归（CI 用）：与 foundation 配置分开，避免测试夹具的 fetch 禁用与
 * assertTestEnvironment 影响纯组件测试；环境由各文件的 @vitest-environment 指令指定。
 */
export default defineConfig({
  root: path.resolve(import.meta.dirname),
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@contracts": path.resolve(import.meta.dirname, "contracts"),
      "@db": path.resolve(import.meta.dirname, "db"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.tsx"],
    exclude: [...configDefaults.exclude, "**/*.real.test.ts"],
    maxWorkers: 1,
    fileParallelism: false,
  },
});
