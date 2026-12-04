"""Fixed integration-only release controller. No migrations, restores or deletion."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import subprocess
import sys
import time
from uuid import uuid4

BASE = Path("/data/fde/environments/integration")
UNIT = "fde-integration.service"
CURRENT = BASE / "current"
RELEASE = re.compile(r"/data/fde/releases/([a-f0-9]{40})/[1-9][0-9]*-[1-9][0-9]*")


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def run(args, *, env=None, timeout=90, capture=True, reason="command-failed"):
    # Child diagnostics can contain real configuration. Keep only fixed codes.
    result = subprocess.run(args, env=env, stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, text=True, timeout=timeout, check=False)
    require(result.returncode == 0, reason)
    return result.stdout.strip() if capture else ""


def trusted(path, *, directory=False):
    st = path.lstat()
    require(st.st_uid == 0 and not st.st_mode & 0o022 and
            (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode)), "untrusted-path")


def parents(path):
    for parent in reversed(path.parents):
        trusted(parent, directory=True)


def candidate(value):
    path = Path(value)
    match = RELEASE.fullmatch(value)
    require(match is not None and str(path.resolve(strict=True)) == value, "invalid-release-path")
    parents(path)
    trusted(path, directory=True)
    # Never run even the packaged verifier as root. Root owns every member;
    # internal relative symlinks are checked by the package verifier itself.
    count = 0
    for folder, dirs, files in os.walk(path, followlinks=False):
        for name in dirs + files:
            member = Path(folder) / name
            st = member.lstat()
            count += 1
            require(count <= 100_000 and st.st_uid == 0, "untrusted-member")
            if stat.S_ISLNK(st.st_mode):
                require(not os.path.isabs(os.readlink(member)) and member.resolve(strict=True).is_relative_to(path),
                        "external-release-link")
            else:
                require(not st.st_mode & 0o022 and (stat.S_ISDIR(st.st_mode) or
                        (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)), "untrusted-member")
    manifest = json.loads((path / "release-manifest.json").read_text())
    require(manifest.get("commit") == match[1] and manifest.get("channel") == "integration" and
            re.fullmatch(r"[a-f0-9]{40}", manifest.get("sourceTree", "")), "invalid-manifest")
    env = {"PATH": "/usr/bin:/bin", "FDE_EXPECT_COMMIT": match[1], "FDE_EXPECT_TREE": manifest["sourceTree"],
           "DATABASE_PATH": str(BASE / "data/db/fde_training.db"), "HOME": str(BASE / "data/tmp"),
           "TMPDIR": str(BASE / "data/tmp")}
    for command in ([str(path / "runtime/node"), str(path / "tools/verify.mjs")],
                    [str(path / "runtime/node"), str(path / "tools/bootstrap/cli.mjs"), "verify"]):
        run(["/usr/sbin/runuser", "-u", "fde", "--", *command], env=env, timeout=120, capture=False)
    return {"path": value, "commit": match[1], "sourceTree": manifest["sourceTree"],
            "manifestSha256": hashlib.sha256((path / "release-manifest.json").read_bytes()).hexdigest()}


def show(key):
    return run(["/usr/bin/systemctl", "show", UNIT, "--property=" + key, "--value"], timeout=10)


def stop():
    run(["/usr/bin/systemctl", "stop", UNIT], timeout=45, capture=False, reason="service-stop-failed")
    # A failed ExecStartPre can remain failed after stop although it has no
    # process. Failed is quiescent only with BOTH PID and cgroup proofs below;
    # start_healthy resets that retained failure before starting the old release.
    require(show("MainPID") == "0" and show("ActiveState") in ("inactive", "failed"), "stop-incomplete")
    group = Path("/sys/fs/cgroup/system.slice") / UNIT / "cgroup.events"
    require(not group.exists() or "populated 0" in group.read_text().splitlines(), "process-group-not-empty")


def replace(target):
    # Same-filesystem atomic replace, never unlink current. The temporary name
    # is exclusive; a crash can leave it for manual inspection, never bulk-clean.
    temporary = BASE / (".current-" + uuid4().hex)
    temporary.symlink_to(target)
    os.replace(temporary, CURRENT)
    fd = os.open(BASE, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def start_healthy(target):
    # A cleanly stopped unit may already have been garbage-collected by
    # systemd. reset-failed does not load it and then returns NoSuchUnit.
    if show("ActiveState") == "failed":
        run(["/usr/bin/systemctl", "reset-failed", UNIT], timeout=10, capture=False, reason="service-reset-failed")
    run(["/usr/bin/systemctl", "start", UNIT], timeout=90, capture=False, reason="service-start-failed")
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        pid = show("MainPID")
        if pid.isdecimal() and int(pid) > 0:
            proc = Path("/proc") / pid
            try:
                executable = str((proc / "exe").resolve(strict=True))
                argv = (proc / "cmdline").read_bytes().split(b"\0")
                if executable == target + "/runtime/node" and os.fsencode(target + "/app/boot.js") in argv:
                    # Enter the actual service namespace. On a real installation
                    # this is the host network; CI supplies its own isolated one.
                    check = subprocess.run(["/usr/bin/nsenter", "--target", pid, "--net", "/usr/bin/python3", "-c",
                        "import http.client; c=http.client.HTTPConnection('127.0.0.1',18080,timeout=3);"
                        "c.request('GET','/'); r=c.getresponse(); assert r.status==200 and b'/assets/' in r.read(2097152)"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=6, check=False)
                    if check.returncode == 0:
                        return int(pid)
            except (OSError, subprocess.TimeoutExpired):
                pass
        if show("ActiveState") in ("failed", "inactive"):
            raise Refused("candidate-start-failed")
        time.sleep(0.5)
    raise Refused("candidate-health-timeout")


def main():
    os.umask(0o077)
    require(os.geteuid() == 0 and len(sys.argv) == 4 and sys.argv[1] in ("switch", "rollback"), "arguments")
    action, target, expected = sys.argv[1:]
    require(RELEASE.fullmatch(target) and RELEASE.fullmatch(expected) and target != expected, "arguments")
    # First deployment is explicit provisioning, not an implicit current=none.
    for path in (Path("/run"), Path("/data"), Path("/data/fde"), BASE):
        parents(path)
        trusted(path, directory=True)
    lockdir = Path("/run/fde-release")
    lockdir.mkdir(mode=0o700, exist_ok=True)
    trusted(lockdir, directory=True)
    with os.fdopen(os.open(lockdir / "integration.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock:
        lock_stat = os.fstat(lock.fileno())
        require(lock_stat.st_uid == 0 and lock_stat.st_nlink == 1 and
                not lock_stat.st_mode & 0o077 and stat.S_ISREG(lock_stat.st_mode), "unsafe-lock")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Refused("release-busy") from None
        require(CURRENT.is_symlink() and str(CURRENT.resolve(strict=True)) == expected, "current-conflict")
        require(show("User") == "fde" and show("ControlGroup") == "/system.slice/" + UNIT, "unexpected-service")
        run(["/usr/local/libexec/fde-integration-start", "check-mount"], capture=False)
        trusted(BASE / ".env")
        old = candidate(expected)
        new = candidate(target)
        recorddir = Path("/data/fde/.deployment/records/integration")
        # Validate each existing component before descending. mkdir(parents=True)
        # could otherwise create a directory through a misconfigured symlink
        # before the later trust check notices it.
        for folder in (Path("/data/fde/.deployment"), recorddir.parent, recorddir):
            folder.mkdir(mode=0o700, exist_ok=True)
            trusted(folder, directory=True)
        record = {"format": "fde-integration-switch-v1", "action": action, "old": old, "new": new,
                  "invokedBy": os.environ.get("SUDO_USER") or pwd.getpwuid(os.getuid()).pw_name,
                  "configSha256": hashlib.sha256((BASE / ".env").read_bytes()).hexdigest(),
                  "status": "prepared", "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        destination = recorddir / (time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()) + "-" + uuid4().hex + ".json")
        def save():
            try:
                with destination.open("w") as stream:
                    json.dump(record, stream, sort_keys=True)
                    stream.flush()
                    os.fsync(stream.fileno())
            except OSError:
                raise Refused("record-io-failed") from None
        record_io_failed = False
        def save_recovery():
            # Audit storage is allowed to fail; physical recovery must still run.
            # Preserve a non-zero outcome and fixed stdout diagnostics even when
            # the final recovery record cannot be made durable.
            nonlocal record_io_failed
            try:
                save()
            except Refused as error:
                if str(error) != "record-io-failed":
                    raise
                record_io_failed = True
        save()
        def interrupted(_signum, _frame):
            raise Refused("interrupted")
        signal.signal(signal.SIGTERM, interrupted)
        signal.signal(signal.SIGINT, interrupted)
        # No service action has begun. Fail closed if either pre-stop record
        # cannot be persisted; do not stop/restart an otherwise healthy service.
        record["status"] = "stopping"
        save()
        try:
            stop()
            record["status"] = "switching"
            save()
            replace(target)
            record["mainPid"] = start_healthy(target)
            record["status"] = "completed"
            save()
            print("FDE_RELEASE_COMPLETED " + destination.name)
        except Exception as error:
            # Keep non-zero even if recovery succeeds. Suppress raw errors.
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            record["reason"] = str(error) if isinstance(error, Refused) else "operation-failed"
            record_io_failed = record["reason"] == "record-io-failed"
            record["status"] = "recovering"
            save_recovery()
            try:
                stop()
                replace(expected)
                record["recoveredPid"] = start_healthy(expected)
                record["status"] = "candidate-failed-old-restored"
            except Exception as recovery_error:
                record["status"] = "recovery-failed-manual-intervention"
                record["recoveryReason"] = str(recovery_error) if isinstance(recovery_error, Refused) else "operation-failed"
            save_recovery()
            print("FDE_RELEASE_FAILED " + record["status"] + " " + destination.name)
            print("FDE_RELEASE_DIAG " + record["reason"] + " " + record.get("recoveryReason", "recovered"))
            if record_io_failed:
                print("FDE_RELEASE_RECORD_FAILED record-io-failed")
            return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        reason = str(error) if isinstance(error, Refused) else "validation-failed"
        sys.exit("FDE_RELEASE_REFUSED " + reason)
