"""Recover only the active FDE service after two failed internal checks."""
import subprocess
import sys
import time

UNIT = "fde-https-backend.service"


def active_pid():
    output = subprocess.check_output(["systemctl", "show", UNIT, "-p", "ActiveState", "-p", "MainPID"], text=True)
    fields = dict(line.split("=", 1) for line in output.splitlines())
    return int(fields["MainPID"]) if fields["ActiveState"] == "active" else 0


pid = active_pid()
if not pid:
    sys.exit(0)
probe = [sys.executable, "/etc/fde-https/check.py", "backend", "--app-pid", str(pid)]
for attempt in range(2):
    if subprocess.run(probe).returncode == 0 or active_pid() != pid:
        sys.exit(0)
    if attempt == 0:
        time.sleep(5)
if active_pid() == pid:
    # A concurrent operator stop must not be undone. systemd owns termination and restart.
    subprocess.run(["systemctl", "--no-block", "try-restart", UNIT], check=True)
