// dev-watch-child-guard.cjs — loaded into the supervised vite child via NODE_OPTIONS=--require.
// If the supervisor dies (even via taskkill /F, which sends no signal), the child must not stay
// behind holding the port. Poll the supervisor PID and exit as soon as it disappears.
const supervisorPid = Number(process.env.FDE_DEV_SUPERVISOR_PID || 0);

if (supervisorPid > 0) {
  const timer = setInterval(() => {
    try {
      process.kill(supervisorPid, 0);
    } catch {
      // Supervisor is gone: release the port and exit. No log — its console is already gone.
      process.exit(0);
    }
  }, 500);
  timer.unref();
}
