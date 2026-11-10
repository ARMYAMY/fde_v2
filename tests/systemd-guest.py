"""Run only inside the synthetic, NIC-less CI guest. Never imported by the application."""
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tarfile
import threading
import time
import traceback
import urllib.request

ROOT = Path("/root/fde-app-dev")
CONF = Path("/etc/fde-https")
UNITS = Path("/etc/systemd/system")
APP = "fde-https-backend.service"
GW = "fde-https-gateway.service"
HOTEL = (443, 18898, 18899)


def run(*args, **options):
    return subprocess.run(args, check=True, text=True, **options)


def ctl(*args):
    return subprocess.check_output(["systemctl", *args], text=True).strip()


def pid(unit):
    return int(ctl("show", "-p", "MainPID", "--value", unit))


def install():
    src = Path("/mnt/fde-fixture")
    release = ROOT / "release"
    release.mkdir(parents=True)
    with tarfile.open(src / "release.tgz") as archive:
        for member in archive:
            name = Path(member.name)
            assert not name.is_absolute() and ".." not in name.parts and (member.isdir() or member.isfile())
            archive.extract(member, release)
    native = release / "build/Release"
    native.mkdir(parents=True)
    shutil.copyfile(src / "better_sqlite3.node", native / "better_sqlite3.node")
    (release / "package.json").write_text('{"type":"module"}')
    shutil.copyfile(src / "fixture.db", ROOT / "fixture.db")
    node = Path("/usr/local/node20/bin/node")
    node.parent.mkdir(parents=True)
    for binary, target in [("node", node), ("caddy", Path("/usr/local/bin/caddy"))]:
        shutil.copyfile(src / binary, target)
        target.chmod(0o755)
    run("useradd", "--system", "--user-group", "--shell", "/usr/sbin/nologin", "fde-caddy")
    CONF.mkdir(mode=0o755)
    bundle = release / "https"
    for name in ("Caddyfile", "tls-internal.caddy", "check.py", "hotel-ports.py"):
        shutil.copyfile(bundle / name, CONF / name)
    for file in (bundle / "systemd").iterdir():
        shutil.copyfile(file, (CONF if file.suffix == ".py" else UNITS) / file.name)
    (CONF / "backend.env").write_text(f"DATABASE_PATH={ROOT}/fixture.db\nFDE_BOOT_ENTRY={release}/boot.js\nAPP_SECRET=isolated-systemd-test-only-passphrase-123456789\n")
    (CONF / "backend.env").chmod(0o600)
    (CONF / "gateway.env").write_text("FDE_PUBLIC_IP=127.0.0.1\nFDE_TLS_CONFIG=tls-internal.caddy\nFDE_GATEWAY_MODE=live\n")
    dest = Path("/usr/local/lib/fde-vm.py")
    shutil.copyfile(__file__, dest)
    (UNITS / "fde-ci-hotel.service").write_text(
        f"[Unit]\nBefore={APP} {GW}\n[Service]\nType=notify\nExecStart=/usr/bin/python3 {dest} hotel\n[Install]\nWantedBy=multi-user.target\n")
    (UNITS / "fde-ci-check.service").write_text(
        f"[Unit]\nAfter={APP} {GW} fde-ci-hotel.service\n[Service]\nExecStart=/usr/bin/python3 -u {dest} verify\nStandardOutput=tty\nStandardError=tty\nTTYPath=/dev/ttyS1\n[Install]\nWantedBy=multi-user.target\n")
    run("systemd-analyze", "verify", *map(str, UNITS.glob("fde-https-*")))
    ctl("daemon-reload")
    ctl("enable", APP, GW, "fde-ci-hotel.service", "fde-ci-check.service")


def hotel_fixture():
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(str(self.server.server_port).encode())

        def log_message(self, *args):
            pass
    servers = [http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler) for port in HOTEL]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    with open("/run/fde-ci-hotel.json", "x") as f:
        run("python3", CONF / "hotel-ports.py", stdout=f)
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
        notify.sendto(b"READY=1", os.environ["NOTIFY_SOCKET"].replace("@", "\0", 1))
    threading.Event().wait()


def check(mode):
    args = ["python3", CONF / "check.py", mode]
    if mode != "maintenance":
        args += ["--app-pid", str(pid(APP))]
    if mode != "backend":
        args += ["--gateway-pid", str(pid(GW))]
    return subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def until(predicate, timeout=50):
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise RuntimeError("Timed out waiting for " + repr(predicate))
        time.sleep(0.25)


def verify():
    ca = Path("/var/lib/fde-caddy/caddy/pki/authorities/local/root.crt")
    os.environ.update(FDE_PUBLIC_IP="127.0.0.1", FDE_HTTPS_PORT="18890", FDE_APP_PORT="18990", FDE_CA_FILE=str(ca))
    errors = []
    done = threading.Event()
    def observe_hotel():
        while not done.is_set():
            for port in HOTEL:
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2) as res:
                        assert res.read() == str(port).encode()
                except Exception as exc:
                    errors.append(str(exc))
            done.wait(.2)
    observer = threading.Thread(target=observe_hotel)
    observer.start()
    try:
        print("Checking both services after boot", flush=True)
        until(lambda: check("live"))
        assert all(ctl("is-enabled", s) == "enabled" for s in (APP, GW))
        assert ctl("is-active", "fde-https-backend-health.timer") == "active"
        print("FDE_VM_CHECK cold boot started both enabled services on their assigned ports")
        fingerprint = hashlib.sha256(ca.read_bytes()).digest()
        for unit, other in [(GW, APP), (APP, GW)]:
            print("Checking recovery of", unit, flush=True)
            old, steady = pid(unit), pid(other)
            ctl("kill", "--kill-who=main", "--signal=SIGKILL", unit)
            assert pid(other) == steady
            if unit == GW:
                assert check("backend")
            else:
                result = run("curl", "-qsS", "--cacert", str(ca), "-o", "/dev/null", "-w", "%{http_code}",
                             "https://127.0.0.1:18890/api/trpc/ping", capture_output=True)
                assert result.stdout == "502", result.stdout
            until(lambda: pid(unit) not in (0, old) and check("live"))
            assert pid(other) == steady and hashlib.sha256(ca.read_bytes()).digest() == fingerprint
            print("FDE_VM_CHECK independent automatic recovery", unit)
        for unit, other, port, kind in [(GW, APP, 18890, socket.SOCK_STREAM),
                                        (APP, GW, 18990, socket.SOCK_STREAM),
                                        (GW, APP, 18890, socket.SOCK_DGRAM)]:
            steady = pid(other)
            ctl("stop", unit)
            with socket.socket(type=kind) as owner:
                owner.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                owner.bind(("127.0.0.2", port))
                if kind == socket.SOCK_STREAM:
                    owner.listen()
                owner.settimeout(2)
                subprocess.run(["systemctl", "start", unit], capture_output=True)
                until(lambda: ctl("show", "-p", "SubState", "--value", unit) == "auto-restart")
                if kind == socket.SOCK_STREAM:
                    with socket.create_connection(owner.getsockname(), timeout=2):
                        peer, _ = owner.accept()
                        peer.close()
                else:
                    with socket.socket(type=kind) as client:
                        client.sendto(b"hotel-fixture", owner.getsockname())
                        assert owner.recv(32) == b"hotel-fixture"
                assert pid(other) == steady
            until(lambda: check("live"))
            assert pid(other) == steady
            print("FDE_VM_CHECK foreign listener preserved and service recovered after release", port, kind.name)
        old, steady = pid(APP), pid(GW)
        ctl("kill", "--kill-who=main", "--signal=SIGSTOP", APP)
        ctl("start", "--no-block", "fde-https-backend-health.service")
        until(lambda: pid(APP) not in (0, old) and check("live"), timeout=85)
        assert pid(GW) == steady
        print("FDE_VM_CHECK internal health check recovered a stalled backend without restarting Caddy")
        env = CONF / "gateway.env"
        env.write_text(env.read_text().replace("=live", "=maintenance"))
        ctl("reload", GW)
        until(lambda: check("maintenance"))
        old, steady = pid(GW), pid(APP)
        ctl("kill", "--kill-who=main", "--signal=SIGKILL", GW)
        until(lambda: pid(GW) not in (0, old) and check("maintenance"))
        assert pid(APP) == steady and check("backend")
        print("FDE_VM_CHECK maintenance mode and CA persisted across gateway failure")
        run("python3", CONF / "hotel-ports.py", "--compare", "/run/fde-ci-hotel.json")
    finally:
        done.set()
        observer.join()
    assert not errors, errors[:3]


if set(p.name for p in Path("/sys/class/net").iterdir()) != {"lo"} or subprocess.check_output(
        ["systemd-detect-virt", "--vm"], text=True).strip() not in ("kvm", "qemu"):
    raise SystemExit("Requires an offline disposable QEMU guest")
if sys.argv[1] == "install":
    install()
elif sys.argv[1] == "hotel":
    hotel_fixture()
elif sys.argv[1] == "verify":
    try:
        verify()
        print("FDE_VM_PASS")
    except BaseException:
        traceback.print_exc()
        subprocess.run(["journalctl", "-b", "-u", APP, "-u", GW, "-u", "fde-ci-hotel.service",
                        "-u", "fde-https-backend-health.service", "-n", "75", "--no-pager"])
        raise
    finally:
        ctl("poweroff", "--no-block")
