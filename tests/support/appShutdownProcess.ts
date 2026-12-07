// CI-only child process. Uses a private, marked SQLite fixture and real queues.
import fs from "node:fs";
import path from "node:path";
import { createLifecycle, installShutdownSignals } from "../../api/core/runtime/lifecycle";
import { startWorkspaceWorker } from "../../api/services/workspaceWorker";
import { getSqliteClient } from "../../api/queries/connection";

if (process.env.NODE_ENV !== "test" || !process.env.FDE_TEST_ROOT || !process.send) throw Error("FIXTURE_ONLY");
const root = path.resolve(process.env.FDE_TEST_ROOT);
const marker = JSON.parse(fs.readFileSync(path.join(root, "run.json"), "utf8"));
if (marker.runId !== process.env.FDE_TEST_RUN_ID || marker.purpose !== "fde-test-fixtures-only") throw Error("FIXTURE_MARKER");
const input = JSON.parse(process.argv[2]) as { mode: "drain" | "timeout" | "resume" };
const runtime = createLifecycle(input.mode === "timeout" ? 150 : 5_000);
// The production HTTP listener keeps its process alive. This queue-only actor
// has an unref'ed worker interval, so retain a fixture-owned handle until the
// signal coordinator exits rather than racing natural event-loop shutdown.
const keepAlive = setInterval(() => undefined, 60_000);
installShutdownSignals(runtime, process, code => {
  clearInterval(keepAlive);
  process.exit(code);
});
runtime.onStop("notification", () => { process.send!({ kind: "stopping" }); });
const sqlite = getSqliteClient();
const stop = startWorkspaceWorker({ intervalMs: 50, jobHandlers: { shutdown_fixture: async job => {
  process.send!({ kind: "running", id: job.id });
  if (input.mode !== "resume") await new Promise<void>(resolve => {
    process.once("message", message => {
      if ((message as { kind?: string }).kind === "release") resolve();
    });
  });
  sqlite.prepare("INSERT INTO fixture_effects(business_key) VALUES (?) ON CONFLICT DO NOTHING").run(job.businessKey);
  setImmediate(() => process.send!({ kind: "completed" }));
  return { persisted: true };
} } });
runtime.onStop("workspace", stop);
process.send!({ kind: "ready" });
