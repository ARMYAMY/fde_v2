import { describe, expect, it } from "vitest";
import { runBoundedProcess } from "../../scripts/ci/bounded-process";

describe("hosted check deadlines", () => {
  const env = { PATH: "/usr/local/bin:/usr/bin:/bin" };
  it("preserves successful exit status", async () => {
    expect(await runBoundedProcess(process.execPath, ["-e", "process.exit(0)"], { env, timeoutMs: 2000 })).toMatchObject({ code: 0, timedOut: false });
  });
  it("preserves failed exit status", async () => {
    expect(await runBoundedProcess(process.execPath, ["-e", "process.exit(7)"], { env, timeoutMs: 2000 })).toMatchObject({ code: 7, timedOut: false });
  });
  it("kills a check that ignores TERM instead of waiting indefinitely", async () => {
    const events: string[] = [];
    const result = await runBoundedProcess(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], {
      env, timeoutMs: 1500, graceMs: 100, onEvent: event => events.push(event),
    });
    expect(result).toMatchObject({ signal: "SIGKILL", timedOut: true });
    expect(events).toEqual(["timeout-term", "timeout-kill", "exit"]);
  });
});
