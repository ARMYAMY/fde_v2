"""Run only inside the synthetic, NIC-less CI guest. Never imported by the application."""
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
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
LEGACY = "fde-workbench-18890.service"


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
    shutil.copytree(src / "node_modules", ROOT / "node_modules")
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
    if (src / "rollback-only").exists():
        (ROOT / "rollback-only").touch()
    dest = Path("/usr/local/lib/fde-vm.py")
    shutil.copyfile(__file__, dest)
    (UNITS / "fde-ci-hotel.service").write_text(
        f"[Unit]\nBefore={APP} {GW}\n[Service]\nType=notify\nExecStart=/usr/bin/python3 {dest} hotel\n[Install]\nWantedBy=multi-user.target\n")
    (UNITS / "fde-ci-check.service").write_text(
        f"[Unit]\nAfter={APP} {GW} fde-ci-hotel.service\n[Service]\nExecStart=/usr/bin/python3 -u {dest} verify\nStandardOutput=tty\nStandardError=tty\nTTYPath=/dev/ttyS1\n[Install]\nWantedBy=multi-user.target\n")
    run("systemd-analyze", "verify", *map(str, UNITS.glob("fde-https-*")))
    # Stand-in for the retired HTTP supervisor. It really binds 18890 before the cutover.
    (UNITS / LEGACY).write_text("[Service]\nExecStart=/usr/bin/python3 -m http.server 18890 --bind 127.0.0.1\n"
                                "[Install]\nWantedBy=multi-user.target\n")
    ctl("daemon-reload")
    ctl("enable", "--now", LEGACY)
    until(lambda: subprocess.run(["curl", "-qfsS", "--max-time", "1", "-o", "/dev/null",
                                  "http://127.0.0.1:18890/"], capture_output=True).returncode == 0)
    ctl("disable", "--now", LEGACY)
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


def rollback_rehearsal():
    # Both ends of this link are inside the NIC-less guest. The client cannot use server loopback.
    for args in [("netns", "add", "fde-client"),
                 ("link", "add", "fde-server", "type", "veth", "peer", "name", "fde-client0"),
                 ("link", "set", "fde-client0", "netns", "fde-client"),
                 ("addr", "add", "192.0.2.1/30", "dev", "fde-server"),
                 ("link", "set", "fde-server", "up"),
                 ("-n", "fde-client", "addr", "add", "192.0.2.2/30", "dev", "fde-client0"),
                 ("-n", "fde-client", "link", "set", "fde-client0", "up")]:
        run("ip", *args)
    ca = Path("/var/lib/fde-caddy/caddy/pki/authorities/local/root.crt")
    os.environ.update(FDE_PUBLIC_IP="127.0.0.1", FDE_HTTPS_PORT="18890", FDE_APP_PORT="18990", FDE_CA_FILE=str(ca))
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    state = ROOT / "rollback-test-state.json"
    old = ROOT / "recovery/boot.js"
    db = ROOT / "fixture.db"

    assert ctl("show", "-p", "UnitFileState", "--value", LEGACY) == "disabled" and pid(LEGACY) == 0

    def hotels():
        run("python3", CONF / "hotel-ports.py", "--compare", "/run/fde-ci-hotel.json")
        for port in HOTEL:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2) as res:
                assert res.read() == str(port).encode()

    def maintenance():
        assert check("maintenance")
        for path in ("/", "/api/trpc/ping"):
            response = run("ip", "netns", "exec", "fde-client", "curl", "-qsS", "--max-time", "4",
                           "--noproxy", "*", "--cacert", str(ROOT / "client-ca.crt"),
                           "--connect-to", "127.0.0.1:18890:192.0.2.1:18890", "-w", "%{http_code}",
                           "https://127.0.0.1:18890" + path, capture_output=True)
            assert response.stdout == "FDE maintenance503", (path, response.stdout)
        assert Path(f"/proc/{pid(GW)}/exe").resolve() == Path("/usr/local/bin/caddy")

    if not state.exists():
        until(lambda: pid(GW) > 0 and ca.is_file())
        shutil.copyfile(ca, ROOT / "client-ca.crt")
        gateway = CONF / "gateway.env"
        gateway.write_text(gateway.read_text().replace("=live", "=maintenance"))
        ctl("reload", GW)
        maintenance()
        hotels()
        backend = CONF / "backend.env"
        original = backend.read_text()
        candidate = ROOT / "release/boot.js"
        ctl("stop", APP)
        # The genuine candidate passes ExecStartPre and exits on an invalid application secret.
        backend.write_text(original.replace("APP_SECRET=isolated-systemd-test-only-passphrase-123456789", "APP_SECRET="))
        ctl("start", APP)
        until(lambda: ctl("show", "-p", "SubState", "--value", APP) == "auto-restart")
        assert "APP_SECRET is required" in run("journalctl", "-b", "-u", APP, "--no-pager", capture_output=True).stdout
        ctl("stop", APP)
        maintenance()
        hotels()
        old.parent.mkdir()
        shutil.copyfile(ROOT / "release/https/recovery-8621c85/boot.js", old)
        shutil.copyfile(ROOT / "release/package.json", old.parent / "package.json")
        shutil.copytree(ROOT / "release/build", old.parent / "build")
        # Seed after the candidate stops. Only the recovered binary can process these milestones.
        with sqlite3.connect(db) as conn:
            conn.executescript("""
                CREATE TABLE milestones(id INTEGER PRIMARY KEY, customer_id, customer_group_id, project_id,
                    type, title, date, status, note, created_at, updated_at);
                CREATE TABLE group_role_assignments(id INTEGER PRIMARY KEY, customer_group_id, role, user_id,
                    updated_by, created_at, updated_at);
                CREATE TABLE action_items(id INTEGER PRIMARY KEY, customer_group_id, project_id, source_visit_id,
                    source_summary_id, fingerprint UNIQUE, content, owner, due_date, assignee_user_id, assigned_by,
                    assigned_at, priority, notes, source_type, source_ref_id, created_by, completed_at, version,
                    status, status_source, proposed_status, proposed_evidence, proposed_assignee_role,
                    proposed_priority, assignment_proposal_reason, proposal_summary_id, confirmed_by, confirmed_at,
                    evidence_quote, evidence_start, evidence_end, created_at, updated_at);
                INSERT INTO milestones(id,customer_id,customer_group_id,title,date,status)
                    VALUES(901,1,1,'Synthetic rollback check','2000-01-01','upcoming');
            """)
        backend.write_text(original.replace(str(candidate), str(old)) +
                           "VISIT_AI_ANALYSIS_ENABLED=false\nFEATURE_PROJECT_MEMORY_WORKER=false\n")
        ctl("start", APP)
        target = 901
    else:
        assert json.loads(state.read_text())["boot_id"] != boot_id
        target = 902

    until(lambda: check("backend") and check("maintenance"))
    assert str(old).encode() in Path(f"/proc/{pid(APP)}/cmdline").read_bytes().split(b"\0")
    maintenance()
    hotels()
    def reminder_written():
        with sqlite3.connect(db) as conn:
            return conn.execute("""SELECT count(*) FROM action_items a JOIN milestones m ON m.id=a.source_ref_id
                WHERE m.id=? AND m.status='overdue' AND a.fingerprint=? AND a.status_source='system'""",
                (target, f"milestone:{target}")).fetchone()[0] == 1
    until(reminder_written, timeout=40)
    maintenance()
    hotels()
    if target == 901:
        # Stop the old process before seeding the second marker; only the next boot can consume it.
        ctl("stop", APP)
        with sqlite3.connect(db) as conn:
            conn.execute("""INSERT INTO milestones(id,customer_id,customer_group_id,title,date,status)
                         VALUES(902,1,1,'Synthetic reboot check','2000-01-01','upcoming')""")
        state.write_text(json.dumps({"boot_id": boot_id}))
        print("FDE_ROLLBACK_READY candidate failed; old backend created reminder 901; external HTTPS maintenance; hotel ports OK")
    else:
        print("FDE_ROLLBACK_BOOT_PASS distinct boot; Caddy owns 18890; old backend on loopback 18990; external HTTPS maintenance; hotel ports OK; reminder 902 written")


if set(p.name for p in Path("/sys/class/net").iterdir()) != {"lo"} or subprocess.check_output(
        ["systemd-detect-virt", "--vm"], text=True).strip() not in ("kvm", "qemu"):
    raise SystemExit("Requires an offline disposable QEMU guest")
if sys.argv[1] == "install":
    install()
elif sys.argv[1] == "hotel":
    hotel_fixture()
elif sys.argv[1] == "verify":
    try:
        if not (ROOT / "rollback-only").exists() and not (ROOT / "rollback-test-state.json").exists():
            verify()
            print("FDE_VM_PASS")
        rollback_rehearsal()
    except BaseException:
        traceback.print_exc()
        subprocess.run(["journalctl", "-b", "-u", APP, "-u", GW, "-u", "fde-ci-hotel.service",
                        "-u", "fde-https-backend-health.service", "-n", "75", "--no-pager"])
        raise
    finally:
        ctl("poweroff", "--no-block")
