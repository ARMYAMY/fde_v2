"""FDE first HTTPS cut and rollback, using the shipped archive in the offline CI container."""
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import sqlite3
import ssl
import subprocess
import tarfile
import threading
import time
import urllib.request
from urllib.error import HTTPError

if Path.cwd() != Path("/scratch/workspace"):
    raise SystemExit("Use the isolated Linux CI workspace")
if {p.name for p in Path("/sys/class/net").iterdir()} != {"lo"}:
    raise SystemExit("Gateway tests require an offline network namespace")

root = Path("/scratch/https-rehearsal")
root.mkdir(mode=0o700)
checks = json.loads(Path("/release-output/release-checksums.json").read_text())
archive = Path("/release-output") / checks["archive"]
assert hashlib.sha256(archive.read_bytes()).hexdigest() == checks["archiveSha256"]
app = root / "app"
with tarfile.open(archive) as tar:
    for member in tar.getmembers():
        target = Path(member.name)
        if target.is_absolute() or ".." in target.parts or not (member.isfile() or member.isdir()):
            raise ValueError(f"Unexpected release archive member: {member.name}")
    tar.extractall(app)
gateway = app / "https"
manifest = json.loads((app / "release-manifest.json").read_text())
assets = ["Caddyfile", "tls-internal.caddy", "tls-provided.caddy", "README.md", "check.py", "hotel-ports.py", "recovery-8621c85/boot.js"]
for asset in assets:
    assert hashlib.sha256((gateway / asset).read_bytes()).hexdigest() == manifest["files"]["https/" + asset]
print("PASS shipped gateway configuration, health checks and recovery bundle", flush=True)

db = root / "fixture.db"
with sqlite3.connect(db) as conn:
    conn.executescript("""
        CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, display_name TEXT, role TEXT,
          status TEXT, password_hash TEXT, token_version INTEGER DEFAULT 0, created_at INTEGER);
        CREATE TABLE login_logs(id INTEGER PRIMARY KEY, user_id INTEGER, username TEXT, ip TEXT, success INTEGER, created_at INTEGER);
        CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, actor_user_id INTEGER, entity_type TEXT, entity_id INTEGER,
          action TEXT, before_json TEXT, after_json TEXT, source TEXT, created_at INTEGER);
    """)
    hashed = hashlib.scrypt(b"1234", salt=b"fixture-salt", n=16384, r=8, p=1).hex()
    conn.execute("INSERT INTO users VALUES(1,'fixture', 'fixture','user','approved',?,0,0)", ("scrypt:fixture-salt:" + hashed,))

# The deployed server preserves its native SQLite runtime separately from the release archive.
native, = Path("node_modules/better-sqlite3/build/Release").glob("better_sqlite3.node")
(app / "build/Release").mkdir(parents=True)
(app / "build/Release/better_sqlite3.node").symlink_to(native.resolve())
(app / "package.json").write_text('{"type":"module"}')
# The pinned backend imports Canvas at startup and resolves its OCR data with
# createRequire. Keep these runtime packages outside the release, as on the server.
canvas = Path("node_modules/@napi-rs/canvas").resolve(strict=True)
runtime_packages = {
    "@napi-rs/canvas": canvas,
    "@napi-rs/canvas-linux-x64-gnu": (canvas.parent / "canvas-linux-x64-gnu").resolve(strict=True),
    "@tesseract.js-data/chi_sim": Path("node_modules/@tesseract.js-data/chi_sim").resolve(strict=True),
}
for name, source in runtime_packages.items():
    shutil.copytree(source, root / "node_modules" / name)
# Bundles keep better-sqlite3 external (the server ships it as a runtime dependency),
# so the rehearsal needs the real package beside the app, not just the native module.
# Link (not copy) so the package's own pnpm sibling deps such as bindings still resolve.
sqlite_pkg = Path("node_modules/better-sqlite3").resolve(strict=True)
(root / "node_modules" / "better-sqlite3").symlink_to(sqlite_pkg)
os.umask(0o077)
admin = root / "admin.sock"
ca = root / "data/caddy/pki/authorities/local/root.crt"
env = dict(os.environ, NODE_ENV="production", APP_SECRET="test-only-isolated-https-cutover-fixture",
           DATABASE_PATH=str(db), FDE_BIND_HOST="127.0.0.1", FDE_PUBLIC_IP="127.0.0.1",
           FDE_APP_PORT="18990", FDE_HTTPS_PORT="18890", FDE_ADMIN_SOCKET=str(admin),
           FDE_CA_FILE=str(ca), FDE_TLS_CONFIG="tls-internal.caddy",
           XDG_DATA_HOME=str(root / "data"), XDG_CONFIG_HOME=str(root / "config"))
url = "https://127.0.0.1:18890/api/trpc/"
old = gateway / "recovery-8621c85/boot.js"
config = ["--config", str(gateway / "Caddyfile")]
children = []
def start(cmd, **overrides):
    p = subprocess.Popen(cmd, cwd=app, env={**env, **overrides})
    children.append(p)
    return p

def stop(proc):
    proc.terminate()
    proc.wait(timeout=10)

def run(cmd, **overrides):
    subprocess.run(cmd, cwd=app, env={**env, **overrides}, check=True, timeout=15)

def gate(mode, backend=None, proxy=None):
    cmd = ["python3", str(gateway / "check.py"), mode]
    if backend:
        cmd += ["--app-pid", str(backend.pid)]
    if proxy:
        cmd += ["--gateway-pid", str(proxy.pid)]
    # Retry only while processes are starting; surface a failed check at the deadline.
    for _ in range(40):
        if subprocess.run(cmd, env=env, stderr=subprocess.DEVNULL).returncode == 0:
            return
        time.sleep(.15)
    run(cmd)

def reload(mode):
    run(["caddy", "reload", "--force", *config, "--address", "unix/" + str(admin)], FDE_GATEWAY_MODE=mode)

def rpc(base, procedure, payload, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(base + procedure, json.dumps({"json":payload}).encode(), headers)
    ctx = ssl.create_default_context(cafile=str(ca)) if base.startswith("https:") else None
    with urllib.request.urlopen(request, context=ctx, timeout=4) as response:
        return json.load(response)["result"]["data"]["json"]

class Sentinel(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(str(self.server.server_port).encode())
    def log_message(self, *args):
        pass

sentinels = [http.server.ThreadingHTTPServer(("127.0.0.1", port), Sentinel) for port in (443, 18891, 18895, 18896, 18898, 18899)]
failures = []
done = threading.Event()
def monitor():
    while not done.is_set():
        for server in sentinels:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{server.server_port}/", timeout=1) as r:
                    assert r.read() == str(server.server_port).encode()
            except Exception as exc:
                failures.append(str(exc))
        done.wait(.1)

for s in sentinels:
    threading.Thread(target=s.serve_forever, daemon=True).start()
observer = threading.Thread(target=monitor)
observer.start()
try:
    hotel = ["python3", str(gateway / "hotel-ports.py")]
    baseline = root / "hotel-before.json"
    baseline.write_bytes(subprocess.check_output(hotel))
    public = ["python3", str(gateway / "check.py"), "public", "--manifest", str(app / "release-manifest.json")]
    previous = start(["node", str(old)], PORT="18890")
    for _ in range(50):
        if previous.poll() is not None:
            raise RuntimeError("Previous backend exited")
        try:
            with urllib.request.urlopen("http://127.0.0.1:18890/api/trpc/ping", timeout=1) as r:
                assert json.load(r)["result"]["data"]["json"]["ok"]
            break
        except OSError:
            time.sleep(.1)
    else:
        raise AssertionError("Old HTTP backend did not start")
    stop(previous)
    proxy = start(["caddy", "run", *config])
    gate("maintenance", proxy=proxy)
    assert admin.is_socket() and admin.stat().st_mode & 0o777 == 0o600
    assert admin.parent.stat().st_mode & 0o077 == 0
    # Include wildcard and IPv6 listeners: only the fixtures and HTTPS may be listening.
    ports = {int(row.split()[1].split(":")[1], 16)
             for table in ("tcp", "tcp6") if Path("/proc/net", table).exists()
             for row in Path("/proc/net", table).read_text().splitlines()[1:] if row.split()[3] == "0A"}
    assert ports == {18890, *(s.server_port for s in sentinels)}, ports
    run(["node", str(app / "migrate-password-change.js")])
    backend = start(["node", str(app / "boot.js")], PORT="18990")
    gate("backend", backend)
    assert subprocess.run(public, env=env, stderr=subprocess.DEVNULL).returncode != 0
    reload("live")
    gate("live", backend, proxy)
    run(public)
    assert subprocess.run(public, env={**env, "FDE_CA_FILE":""}, stderr=subprocess.DEVNULL).returncode != 0
    run(hotel + ["--compare", str(baseline)])
    public_check = ["python3", str(gateway / "check.py"), "live", "--app-pid", str(backend.pid),
                    "--gateway-pid", str(proxy.pid)]
    assert subprocess.run(public_check, env={**env, "FDE_CA_FILE":""}, stderr=subprocess.DEVNULL).returncode != 0
    gate("backend", backend)
    print("PASS untrusted public certificate fails the HTTPS check while backend remains ready", flush=True)
    page = urllib.request.Request("https://127.0.0.1:18890/login", headers={"Accept": "text/html"})
    with urllib.request.urlopen(page, context=ssl.create_default_context(cafile=str(ca)), timeout=4) as response:
        assert response.status == 200 and response.read() == (app / "public/index.html").read_bytes()
    login = rpc(url, "auth.login", {"username":"fixture","password":"1234"})
    assert login["user"]["passwordChangeOnly"]
    new = "a distinct fixture passphrase for HTTPS"
    rpc(url, "auth.changePassword", {"oldPassword":"1234","newPassword":new}, login["token"])
    assert not rpc(url, "auth.login", {"username":"fixture","password":new})["user"]["passwordChangeOnly"]
    try:
        rpc(url.replace("https:", "http:"), "auth.login", {"username":"fixture","password":new})
        raise AssertionError("Public plaintext accepted login")
    except (HTTPError, ConnectionError):
        pass
    print("PASS cut HTTP to trusted HTTPS, socket permissions, first-login password change", flush=True)
    reload("maintenance")
    gate("maintenance", proxy=proxy)
    stop(backend)
    bad = start(["node", str(app / "boot.js")], PORT="18990", APP_SECRET="")
    assert bad.wait(timeout=10) != 0
    assert subprocess.run(["python3", str(gateway / "check.py"), "backend", "--app-pid", str(bad.pid)], env=env).returncode != 0
    failed_recovery = start(["node", str(old)], PORT="18990", APP_SECRET="")
    assert failed_recovery.wait(timeout=10) != 0
    gate("maintenance", proxy=proxy)
    restored = start(["node", str(old)], PORT="18990")
    gate("backend", restored)
    gate("maintenance", proxy=proxy)
    assert rpc("http://127.0.0.1:18990/api/trpc/", "auth.login", {"username":"fixture","password":new})["token"]
    try:
        rpc(url, "auth.login", {"username":"fixture","password":new})
        raise AssertionError("Recovery exposed old login to the public")
    except HTTPError as exc:
        assert exc.code == 503
    run(hotel + ["--compare", str(baseline)])
    print("PASS failed candidate, prior backend recovered on loopback, changed password retained, HTTPS maintenance", flush=True)
finally:
    for proc in reversed(children):
        if proc.poll() is None:
            stop(proc)
    done.set()
    observer.join(timeout=5)
    for s in sentinels:
        s.shutdown()
        s.server_close()
assert not failures, failures
print("PASS neighboring port responses remained available throughout switch and recovery", flush=True)
# Only synthetic inputs leave this container, for a guest with no network adapter.
fixture = Path("/vm-fixture")
shutil.copyfile(archive, fixture / "release.tgz")
shutil.copyfile(native, fixture / "better_sqlite3.node")
shutil.copytree(root / "node_modules", fixture / "node_modules")
with sqlite3.connect(db) as src, sqlite3.connect(fixture / "fixture.db") as dst:
    src.backup(dst)
