import path from "path";
import { describe, expect, it } from "vitest";
import { getStaticPathCandidates } from "./vite";

describe("getStaticPathCandidates", () => {
  it("prefers the frontend packaged beside the server bundle", () => {
    const bundleDir = path.resolve("releases/workspace-v1");
    const cwd = path.resolve("app-root");

    const candidates = getStaticPathCandidates(bundleDir, cwd);

    expect(candidates[0]).toBe(path.resolve(bundleDir, "public"));
    expect(candidates.indexOf(path.resolve(bundleDir, "public"))).toBeLessThan(
      candidates.indexOf(path.resolve(cwd, "dist/public")),
    );
  });
});
