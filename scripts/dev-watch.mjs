#!/usr/bin/env node
/**
 * dev-watch.mjs — fde_v2 local dev supervisor (zero new dependencies)
 *
 * Why not a vite plugin with server.restart():
 *   @hono/vite-dev-server runs the backend in the vite process and re-runs ssrLoadModule per
 *   request. Editing code takes effect on the next request, but the PID never changes: the
 *   better-sqlite3 connection, module-level timers and module singletons that vite did not
 *   invalidate are all still alive. And if the process dies, nothing brings it back.
 *   This script supervises vite as a child process, so a restart is a real process
 *   replacement: module-level state is reset to zero.
 *
 * Behaviour:
 *   - Watches api/, contracts/, domain/, db/ and .env/.env.local. On change it coalesces events for
 *     ~150ms, stops the vite child, waits for the port, and starts a new one.
 *   - If the child dies unexpectedly (crash / killed), it is respawned (backoff 0.5s..5s).
 *   - src/** and public/** are NOT watched: the frontend keeps using vite's own HMR.
 *   - One log line per restart states the triggering file, the restart number, the old/new PID
 *     and the elapsed time.
 *
 * Usage:
 *   pnpm dev                          # daily entry point (hot restart)
 *   pnpm dev -- --port 3100           # extra args are forwarded to vite verbatim
 *   DEV_WATCH_DIRS=api,db pnpm dev    # watch fewer directories
 *   pnpm dev -- --take-port           # stop whatever holds the dev port before booting
 *
 * Port resolution (important on this machine): the ambient PORT env var belongs to the host
 * application (Ekko Studio, 8748) and must NOT be inherited. Precedence:
 *   --port CLI arg  >  DEV_PORT  >  3000
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync, watch } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const RAW_ARGS = process.argv.slice(2);
const TAKE_PORT = RAW_ARGS.includes("--take-port");
const VITE_ARGS = RAW_ARGS.filter((a) => a !== "--take-port");

function resolvePort() {
  for (let i = 0; i < VITE_ARGS.length; i += 1) {
    const arg = VITE_ARGS[i];
    if (arg === "--port" && VITE_ARGS[i + 1]) return Number(VITE_ARGS[i + 1]);
    if (arg.startsWith("--port=")) return Number(arg.slice("--port=".length));
  }
  if (process.env.DEV_PORT) return Number(process.env.DEV_PORT);
  return 3000;
}

const PORT = resolvePort();
const PROBE_HOSTS = ["127.0.0.1", "::1"];

const WATCH_DIRS = (process.env.DEV_WATCH_DIRS ?? "api,contracts,domain,db")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const WATCH_ROOT_FILES = (process.env.DEV_WATCH_FILES ?? ".env,.env.local")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/** Whole directory segments that never trigger a restart. */
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".vite", "project-files", "_backup_"]);
/** sqlite data files are written constantly while the dev server runs — they must never trigger. */
const SKIP_FILE_RE = /\.(db|db-wal|db-shm|sqlite|sqlite-wal|sqlite-shm)$|\.(test|spec)\.(ts|tsx|js|mjs)$/i;

const DEBOUNCE_MS = 150;
const PORT_FREE_WAIT_MS = 4000;
const BOOT_WAIT_MS = 30000;
/** path -> "mtimeMs:size"; fs.watch on Windows can report events whose file did not actually change */
const fingerprints = new Map();

// ── logging ────────────────────────────────────────────────────────────────
const C = { grey: "\x1b[90m", cyan: "\x1b[36m", yellow: "\x1b[33m", red: "\x1b[31m", reset: "\x1b[0m" };
const ANSI_RE = /\x1b\[[0-9;]*m/g;

function stamp() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(
    d.getSeconds()
  ).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}
function log(msg, color = C.cyan) {
  process.stdout.write(`${color}[dev-watch ${stamp()}]${C.reset} ${msg}\n`);
}
function secs(ms) {
  return (ms / 1000).toFixed(1) + "s";
}

// ── port helpers ───────────────────────────────────────────────────────────
function probeHost(host, timeout = 1200) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: PORT });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function portBusy() {
  for (const host of PROBE_HOSTS) {
    if (await probeHost(host)) return true;
  }
  return false;
}

/** True once something is listening on PORT (vite binds localhost, i.e. ::1 on this box). */
async function waitPortBusy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portBusy()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function portOwners() {
  if (process.platform !== "win32") return [];
  const script = [
    `$ids = Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`,
    "foreach ($id in $ids) {",
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue',
    '  if ($p) { Write-Output ("pid=" + $id + " parent=" + $p.ParentProcessId + " cmd=" + $p.CommandLine) }',
    "}",
  ].join("\n");
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  });
  return (result.stdout || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function killTree(pid, label) {
  if (!pid) return;
  if (process.platform === "win32") {
    const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8" });
    log(`${label}: taskkill /PID ${pid} /T /F -> ${r.status === 0 ? "ok" : "failed"}`, C.grey);
  } else {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/** A listener belongs to this project when its command line points at this worktree. */
function isOurVite(line) {
  const normalized = line.replace(/\\\\/g, "/").replace(/\\/g, "/").toLowerCase();
  const root = ROOT.replace(/\\/g, "/").toLowerCase();
  return normalized.includes(root) || /vite[\\/]bin[\\/]vite\.js/i.test(line);
}

// ── child process ──────────────────────────────────────────────────────────
function resolveViteBin() {
  const bin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(bin)) throw new Error("vite bin not found; run pnpm install first");
  return bin;
}

const viteBin = resolveViteBin();

const state = {
  child: null,
  shuttingDown: false,
  inFlight: false,
  restartCount: 0,
  respawnCount: 0,
  queued: null,
  respawnTimer: null,
  debounceTimer: null,
  changed: new Set(),
  watchers: [],
  poller: null,
  readyMarker: false,
  eaddrInUse: false,
  portFallback: false,
  vitePort: null,
};

function attachOutput(proc) {
  const onData = (chunk) => {
    const text = String(chunk);
    process.stdout.write(chunk);
    const plain = text.replace(ANSI_RE, "");
    if (/ready in\s+\d/i.test(plain)) state.readyMarker = true;
    if (/Port \d+ is in use, trying another one/i.test(plain)) state.portFallback = true;
    const local = /Local:\s+http:\/\/localhost:(\d+)/i.exec(plain);
    if (local) state.vitePort = Number(local[1]);
    if (/EADDRINUSE|address already in use/i.test(plain)) state.eaddrInUse = true;
  };
  proc.stdout.on("data", onData);
  proc.stderr.on("data", onData);
}

function spawnVite(reason) {
  state.readyMarker = false;
  state.eaddrInUse = false;
  state.portFallback = false;
  state.vitePort = null;
  if (state.child && state.child.exitCode === null) {
    // Invariant: never run two vites on one port.
    log(`BUG GUARD: killing still-alive child pid ${state.child.pid} before spawn`, C.red);
    try {
      state.child.kill();
    } catch {
      /* ignore */
    }
  }
  const guard = path.join(HERE, "dev-watch-child-guard.cjs");
  // NODE_OPTIONS is parsed with POSIX-style quoting, so backslashes get eaten: forward slashes only.
  const guardArg = existsSync(guard) ? `--require ${guard.replace(/\\/g, "/")}` : "";
  const nodeOptions = [process.env.NODE_OPTIONS ?? "", guardArg].filter(Boolean).join(" ");
  const proc = spawn(process.execPath, [viteBin, ...VITE_ARGS], {
    cwd: ROOT,
    env: {
      ...process.env,
      FDE_DEV_SUPERVISED: "1",
      FDE_DEV_SUPERVISOR_PID: String(process.pid),
      NODE_OPTIONS: nodeOptions,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: false,
  });
  proc.intentionalStop = false;
  proc.startedAt = Date.now();
  proc.reason = reason;
  attachOutput(proc);
  proc.on("error", (err) => log(`child error: ${err.message}`, C.red));
  proc.on("exit", (code, signal) => onChildExit(proc, code, signal));
  state.child = proc;
  return proc;
}

function onChildExit(proc, code, signal) {
  if (state.child === proc) state.child = null;
  if (state.shuttingDown || proc.intentionalStop) return;
  if (state.eaddrInUse) {
    log(`FATAL: vite could not bind port ${PORT} (EADDRINUSE).`, C.red);
    portOwners().forEach((line) => log(`  ${line}`, C.grey));
    log(`Stop the process above (or run pnpm dev -- --take-port) and start again.`, C.red);
    void shutdown(1);
    return;
  }
  state.respawnCount += 1;
  log(
    `CRASH: vite pid ${proc.pid} exited unexpectedly (code=${code}, signal=${signal}, uptime ${secs(
      Date.now() - proc.startedAt
    )}) - auto respawn`,
    C.red
  );
  scheduleRespawn(`crash of pid ${proc.pid} (code=${code})`);
}

function scheduleRespawn(reason) {
  if (state.shuttingDown || state.respawnTimer) return;
  const delay = Math.min(500 * 2 ** Math.min(state.respawnCount - 1, 4), 5000);
  log(`respawn scheduled in ${delay}ms (${reason})`, C.yellow);
  state.respawnTimer = setTimeout(async () => {
    state.respawnTimer = null;
    if (state.shuttingDown) return;
    if (state.child && state.child.exitCode === null) {
      log("respawn skipped: a child is already running", C.yellow);
      return;
    }
    await bootAndReport(reason);
  }, delay);
}

async function bootAndReport(reason) {
  const started = Date.now();
  const proc = spawnVite(reason);
  log(`vite child started pid=${proc.pid} (${reason})`);
  const deadline = Date.now() + BOOT_WAIT_MS;
  let ready = false;
  while (Date.now() < deadline) {
    if (state.portFallback) break;
    if (state.readyMarker && (state.vitePort === null || state.vitePort === PORT)) {
      ready = true;
      break;
    }
    if (proc.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (state.portFallback || (state.vitePort !== null && state.vitePort !== PORT)) {
    log(
      `FATAL: vite bound port ${state.vitePort ?? "?"} instead of ${PORT}; refusing to pretend it is healthy`,
      C.red
    );
    portOwners().forEach((line) => log(`  ${line}`, C.grey));
    await stopChild("port fallback");
    void shutdown(1);
    return false;
  }
  if (ready) {
    log(`listening on http://localhost:${PORT} (pid ${proc.pid}, boot ${secs(Date.now() - started)})`);
  } else if (proc.exitCode === null) {
    log(`pid ${proc.pid} did not become ready within ${secs(BOOT_WAIT_MS)} (still supervised)`, C.red);
  }
  return ready;
}

async function stopChild(label) {
  const proc = state.child;
  if (!proc) return;
  proc.intentionalStop = true;
  const pid = proc.pid;
  log(`${label}: stopping vite pid ${pid}`, C.grey);
  const exited = new Promise((resolve) => {
    if (proc.exitCode !== null) return resolve();
    proc.once("exit", () => resolve());
    setTimeout(resolve, 2000);
  });
  try {
    proc.kill();
  } catch {
    /* ignore */
  }
  await exited;
  if (!(await waitPortFree(PORT_FREE_WAIT_MS))) {
    killTree(pid, `port ${PORT} not released`);
    await waitPortFree(PORT_FREE_WAIT_MS);
  }
  if (state.child === proc) state.child = null;
  state.respawnCount = 0; // a deliberate restart resets the crash backoff
}

async function waitPortFree(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await portBusy())) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !(await portBusy());
}

async function performRestart(trigger) {
  // A deliberate restart supersedes any pending crash respawn.
  if (state.respawnTimer) {
    clearTimeout(state.respawnTimer);
    state.respawnTimer = null;
  }
  state.restartCount += 1;
  const n = state.restartCount;
  const started = Date.now();
  log(`restart #${n} triggered by ${trigger} -> replacing pid ${state.child?.pid ?? "(none)"}`);
  await stopChild(`restart #${n}`);
  const ready = await bootAndReport(`restart #${n} by ${trigger}`);
  const total = secs(Date.now() - started);
  log(
    `restart #${n} ${ready ? "OK" : "FAILED"} in ${total}, new pid ${state.child?.pid ?? "(none)"}`,
    ready ? C.cyan : C.red
  );
  if (!ready) {
    await stopChild(`restart #${n} (not listening)`);
    state.respawnCount += 1;
    scheduleRespawn(`restart #${n} did not listen on ${PORT}`);
  }
}

function flushChanges() {
  if (state.shuttingDown) return;
  const files = [...state.changed];
  state.changed.clear();
  if (files.length === 0) return;
  const trigger = files.slice(0, 3).join(", ") + (files.length > 3 ? ` (+${files.length - 3} more)` : "");
  if (state.inFlight) {
    state.queued = trigger;
    log(`change during restart: ${trigger} -> coalesced into the next restart`, C.yellow);
    return;
  }
  state.inFlight = true;
  void performRestart(trigger).finally(() => {
    state.inFlight = false;
    if (state.queued) {
      const next = state.queued;
      state.queued = null;
      state.changed.add(next);
      flushChanges();
    }
  });
}

function isIgnoredPath(absPath) {
  const rel = absPath.startsWith(ROOT) ? absPath.slice(ROOT.length + 1) : absPath;
  const norm = rel.split(path.sep).join("/");
  if (norm.split("/").some((part) => SKIP_DIRS.has(part))) return true;
  return SKIP_FILE_RE.test(norm);
}

function isRealChange(absPath, filenameUnknown) {
  if (filenameUnknown) return true;
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return false; // directory notifications: the file events cover them
    const sig = `${st.mtimeMs}:${st.size}`;
    const prev = fingerprints.get(absPath);
    fingerprints.set(absPath, sig);
    return prev !== sig;
  } catch {
    // deleted/renamed away: only a change if we had seen it before
    return fingerprints.delete(absPath);
  }
}

function noteChange(absPath, filenameUnknown = false) {
  if (isIgnoredPath(absPath)) return;
  if (!isRealChange(absPath, filenameUnknown)) return;
  state.changed.add(absPath.startsWith(ROOT) ? absPath.slice(ROOT.length + 1) : absPath);
  if (state.debounceTimer) clearTimeout(state.debounceTimer);
  state.debounceTimer = setTimeout(() => {
    state.debounceTimer = null;
    flushChanges();
  }, DEBOUNCE_MS);
}

// ── watchers ───────────────────────────────────────────────────────────────
function startWatchers() {
  let attached = 0;
  for (const dir of WATCH_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!existsSync(abs)) {
      log(`skipping missing watch dir ${dir}`, C.grey);
      continue;
    }
    try {
      const w = watch(abs, { recursive: true }, (eventType, filename) => {
        const absPath = filename ? path.resolve(abs, filename.toString()) : abs;
        noteChange(absPath, !filename);
        void eventType;
      });
      w.on("error", (err) => log(`watch error (${dir}): ${err.message}`, C.red));
      state.watchers.push(w);
      attached += 1;
    } catch (err) {
      log(`cannot watch ${dir} recursively: ${err.message}`, C.red);
    }
  }
  for (const file of WATCH_ROOT_FILES) {
    const abs = path.join(ROOT, file);
    if (!existsSync(abs)) continue;
    try {
      const w = watch(abs, () => noteChange(abs));
      w.on("error", () => {});
      state.watchers.push(w);
      attached += 1;
    } catch (err) {
      log(`cannot watch ${file}: ${err.message}`, C.red);
    }
  }
  if (attached === 0) {
    log("all fs.watch handles failed; falling back to 400ms polling", C.yellow);
    startPolling();
    return attached;
  }
  log(`watching: ${WATCH_DIRS.join(", ")}${WATCH_ROOT_FILES.length ? " + " + WATCH_ROOT_FILES.join(", ") : ""}`);
  return attached;
}

function snapshot(dir, files = new Map()) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      snapshot(abs, files);
    } else if (entry.isFile() && !isIgnoredPath(abs)) {
      try {
        const st = statSync(abs);
        files.set(abs, `${st.mtimeMs}:${st.size}`);
      } catch {
        /* ignore */
      }
    }
  }
  return files;
}

function startPolling() {
  let last = new Map();
  for (const dir of WATCH_DIRS) {
    const abs = path.join(ROOT, dir);
    if (existsSync(abs)) snapshot(abs, last);
  }
  state.poller = setInterval(() => {
    const next = new Map();
    for (const dir of WATCH_DIRS) {
      const abs = path.join(ROOT, dir);
      if (existsSync(abs)) snapshot(abs, next);
    }
    for (const [file, sig] of next) {
      if (last.get(file) !== sig) noteChange(file);
    }
    last = next;
  }, 400);
}

// ── lifecycle ──────────────────────────────────────────────────────────────
async function preflight() {
  if (!(await portBusy())) return true;
  const owners = portOwners();
  log(`port ${PORT} is already in use`, C.yellow);
  owners.forEach((line) => log(`  ${line}`, C.grey));

  const foreign = owners.filter((line) => !isOurVite(line));
  const takePort = TAKE_PORT;

  if (foreign.length > 0 && !takePort) {
    log(
      `a non-fde_v2 process listens on ${PORT}; not killing it. Stop it yourself, or use --take-port. Booting anyway (vite will report EADDRINUSE if it cannot bind).`,
      C.yellow
    );
    return true;
  }

  // Ours (stale dev server) or --take-port: replace it so exactly one listener survives.
  for (const line of owners) {
    const match = /pid=(\d+)/.exec(line);
    if (match) killTree(Number(match[1]), `${takePort ? "--take-port" : "stale dev"} cleanup`);
  }
  if (await waitPortFree(PORT_FREE_WAIT_MS)) {
    log(`port ${PORT} released`, C.grey);
    return true;
  }
  log(`port ${PORT} is still held; refusing to boot`, C.red);
  return false;
}

let shutdownReason = "";
async function shutdown(code = 0) {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  log(`shutdown (${shutdownReason || "exit"}) - stopping supervised process`, C.yellow);
  for (const w of state.watchers) {
    try {
      w.close();
    } catch {
      /* ignore */
    }
  }
  if (state.poller) clearInterval(state.poller);
  if (state.respawnTimer) clearTimeout(state.respawnTimer);
  if (state.debounceTimer) clearTimeout(state.debounceTimer);
  const proc = state.child;
  if (proc) {
    proc.intentionalStop = true;
    const pid = proc.pid;
    const exited = new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once("exit", () => resolve());
      setTimeout(resolve, 1500);
    });
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
    await exited;
    if (!(await waitPortFree(1500))) killTree(pid, "leftover listener on exit");
  }
  log("exited; port and child process released");
  process.exit(code);
}

process.on("SIGINT", () => {
  shutdownReason = "SIGINT";
  void shutdown(0);
});
process.on("SIGTERM", () => {
  shutdownReason = "SIGTERM";
  void shutdown(0);
});
process.on("SIGHUP", () => {
  shutdownReason = "SIGHUP";
  void shutdown(0);
});

async function main() {
  if (!(await preflight())) process.exit(1);
  log(`supervisor pid ${process.pid}, root ${ROOT}, port ${PORT} (Ctrl+C to stop)`);
  for (const dir of WATCH_DIRS) {
    const abs = path.join(ROOT, dir);
    if (existsSync(abs)) snapshot(abs, fingerprints);
  }
  startWatchers();
  await bootAndReport(`initial boot (supervisor pid ${process.pid})`);
}

void main();
