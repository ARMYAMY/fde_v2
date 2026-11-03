import fs from "node:fs";
import path from "node:path";

type TestEnvironment = Record<string, string | undefined>;
const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Application-level guard only. This is not proof of OS/network isolation. */
export function assertTestEnvironment(env: TestEnvironment, workspace: string) {
  const fail = (reason: string): never => { throw new Error(`TEST_ENVIRONMENT_REFUSED: ${reason}`); };
  if (env.NODE_ENV !== "test") fail("NODE_ENV must be test");
  const runId = env.FDE_TEST_RUN_ID;
  if (!runId || !runIdPattern.test(runId)) fail("a fresh UUID run ID is required");
  const root = path.resolve(workspace, ".local", "test-runs", runId!);
  const expected = {
    FDE_TEST_ROOT: root,
    DATABASE_PATH: path.join(root, "fixture.sqlite"),
    PROJECT_FILE_ROOT: path.join(root, "files"),
    DOTENV_CONFIG_PATH: path.join(root, "test.env"),
    TEMP: path.join(root, "tmp"),
    TMP: path.join(root, "tmp"),
  };
  for (const [key, value] of Object.entries(expected)) {
    if (!env[key] || !path.isAbsolute(env[key]!) || path.resolve(env[key]!) !== value)
      fail(`${key} must point inside this run`);
  }
  // Reject directory junctions and symlinks, including .local's parent chain.
  let current = root;
  while (true) {
    if (!fs.existsSync(current) || fs.lstatSync(current).isSymbolicLink())
      fail("missing or redirected run directory");
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const file of ["run.json", "test.env"]) {
    const entry = path.join(root, file);
    if (!fs.existsSync(entry)) fail("run marker and test environment file are required");
    const stat = fs.lstatSync(entry);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096)
      fail("unsafe run marker or environment file");
  }
  const marker = JSON.parse(fs.readFileSync(path.join(root, "run.json"), "utf8"));
  if (marker.runId !== runId || marker.purpose !== "fde-test-fixtures-only")
    fail("run marker does not match");
  if (fs.readFileSync(expected.DOTENV_CONFIG_PATH, "utf8").trim() !== "# FDE fixture environment only")
    fail("test.env must contain only the fixture comment");
  for (const entry of [expected.DATABASE_PATH, expected.PROJECT_FILE_ROOT, expected.TEMP]) {
    if (fs.existsSync(entry)) {
      const info = fs.lstatSync(entry);
      if (info.isSymbolicLink() || (entry === expected.DATABASE_PATH && (!info.isFile() || info.nlink !== 1)))
        fail("redirected fixture path");
    }
  }
  if (!env.APP_SECRET?.startsWith("test-only-") || Buffer.byteLength(env.APP_SECRET) < 32)
    fail("an explicit test secret is required");
  if (env.LLM_MOCK !== "1" || env.LLM_API_KEY || env.GITHUB_READ_TOKEN || env.NODE_OPTIONS)
    fail("real credentials and Node preload options are not permitted");
  if (env.LLM_BASE_URL !== "http://127.0.0.1:1" || env.GITHUB_API_BASE_URL !== "http://127.0.0.1:1")
    fail("external provider addresses are not permitted");
  for (const key of ["VISIT_AI_ANALYSIS_ENABLED", "FEATURE_PROJECT_MEMORY_WORKER", "FEATURE_PROJECT_GITHUB_SYNC", "FEATURE_PROJECT_MEMORY_SEARCH"])
    if (env[key] !== "false") fail("background workers and integrations must be disabled");
  return { root, databasePath: expected.DATABASE_PATH, fileRoot: expected.PROJECT_FILE_ROOT };
}
