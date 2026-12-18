"""CI-only record I/O faults; real release controller, systemd and packaged app."""
import errno
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

CASES = {"baseline-write", "prepared-write", "after-stop-write", "after-stop-fsync",
         "candidate-write", "recovery-fsync", "recovered-final-fsync"}
RECORDS = Path("/data/fde/.deployment/records/integration")
CURRENT = Path("/data/fde/environments/integration/current")
UNIT = "fde-integration.service"
STAGE = "guard"


def require(condition):
    if not condition:
        raise RuntimeError("record-io-probe-failed")


def main():
    global STAGE
    require(os.geteuid() == 0 and os.environ.get("GITHUB_ACTIONS") == "true" and
            os.environ.get("GITHUB_REPOSITORY") == "ARMYAMY/fde_v2" and
            os.environ.get("FDE_RUNNER_ENVIRONMENT") == "github-hosted" and
            Path("/proc/1/comm").read_text().strip() == "systemd")
    require(len(sys.argv) == 5 and sys.argv[1] in CASES)
    case, source, target, expected = sys.argv[1:]
    if case == "baseline-write":
        path = Path(source)
        require(str(path).startswith(os.environ["RUNNER_TEMP"] + "/fde-mount-vm.") and
                path.name == "reviewed-controller.py" and path.resolve(strict=True) == path)
    else:
        require(source == "/usr/local/libexec/fde-integration-release.py")
    STAGE = "load"
    spec = importlib.util.spec_from_file_location("fde_record_io_subject", source)
    controller = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(controller)
    require(controller.RELEASE.fullmatch(target) and controller.RELEASE.fullmatch(expected))
    require(str(CURRENT.resolve(strict=True)) == expected)
    def pid():
        return int(subprocess.check_output(["systemctl", "show", UNIT, "-p", "MainPID", "--value"], text=True))
    initial_pid = pid()
    require(initial_pid > 0)
    active = case == "prepared-write"
    hits = stops = candidate_attempts = recovery_attempts = 0
    original_open, original_fsync = Path.open, os.fsync
    real_stop, real_start = controller.stop, controller.start_healthy

    def stop():
        nonlocal active, stops
        real_stop()
        stops += 1
        if case in ("baseline-write", "after-stop-write", "after-stop-fsync"):
            active = True

    def start(release):
        nonlocal active, candidate_attempts, recovery_attempts
        if release == target:
            candidate_attempts += 1
        else:
            recovery_attempts += 1
        try:
            return real_start(release)
        except Exception:
            if case in ("candidate-write", "recovery-fsync"):
                active = True
            raise

    class FailingWriter:
        def __init__(self, stream):
            self.stream = stream
        def __enter__(self):
            self.stream.__enter__()
            return self
        def __exit__(self, *args):
            return self.stream.__exit__(*args)
        def __getattr__(self, name):
            return getattr(self.stream, name)
        def write(self, value):
            nonlocal hits
            if active:
                hits += 1
                raise OSError(errno.EIO, "synthetic record write failure")
            return self.stream.write(value)

    def open_record(path, *args, **kwargs):
        stream = original_open(path, *args, **kwargs)
        mode = args[0] if args else kwargs.get("mode", "r")
        if case.endswith("write") and path.parent == RECORDS and "w" in mode:
            return FailingWriter(stream)
        return stream

    def fsync_record(fd):
        nonlocal hits
        path = Path(os.readlink("/proc/self/fd/" + str(fd)))
        if path.parent == RECORDS and stat.S_ISREG(os.fstat(fd).st_mode):
            fail = active and case in ("after-stop-fsync", "recovery-fsync")
            if case == "recovered-final-fsync":
                with original_open(path) as stream:
                    fail = json.load(stream).get("status") == "candidate-failed-old-restored"
            if fail:
                hits += 1
                raise OSError(errno.EIO, "synthetic record fsync failure")
        return original_fsync(fd)

    controller.stop, controller.start_healthy = stop, start
    Path.open, os.fsync = open_record, fsync_record
    sys.argv = [source, "switch", target, expected]
    STAGE = "run"
    try:
        try:
            result = controller.main()
        except Exception as error:
            reason = str(error) if isinstance(error, controller.Refused) else "validation-failed"
            print("FDE_RELEASE_REFUSED " + reason)
            result = 1
    finally:
        Path.open, os.fsync = original_open, original_fsync
    STAGE = "check"
    final_pid = pid()
    state = "stopped" if final_pid == 0 else "same" if final_pid == initial_pid else "changed"
    print(f"FDE_RECORD_IO_STATE {case} result={result} faults={hits} stops={stops} starts={candidate_attempts}/{recovery_attempts} pid={state}")
    require(result != 0 and hits > 0 and str(CURRENT.resolve(strict=True)) == expected)
    if case == "baseline-write":
        require(stops == 1 and candidate_attempts == 0 and recovery_attempts == 0 and final_pid == 0 and hits >= 2)
    elif case == "prepared-write":
        require(stops == 0 and candidate_attempts == 0 and recovery_attempts == 0 and final_pid == initial_pid)
    elif case == "recovery-fsync":
        require(candidate_attempts == 1 and recovery_attempts == 1 and final_pid == 0 and hits >= 2)
    else:
        require(recovery_attempts == 1 and final_pid > 0 and final_pid != initial_pid)
        if case in ("after-stop-write", "after-stop-fsync"):
            require(candidate_attempts == 0 and hits >= 3)
        else:
            require(candidate_attempts == 1)
        if case == "candidate-write":
            require(hits >= 2)
    print(f"FDE_RECORD_IO_PASS {case} faults={hits} stops={stops} starts={candidate_attempts}/{recovery_attempts}")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("FDE_RECORD_IO_ERROR probe-failed-" + STAGE)
