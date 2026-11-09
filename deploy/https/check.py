"""Read-only Linux FDE cutover checks. Supply PIDs from the FDE service manager."""
import argparse
import json
import os
from pathlib import Path
import subprocess


def check_listener(pid, port, loopback):
    sockets = set()
    for fd in Path(f"/proc/{pid}/fd").iterdir():
        try:
            sockets.add(os.readlink(fd))
        except FileNotFoundError:
            # A completed request can close its descriptor during this snapshot.
            continue
    found = False
    for table in ("tcp", "tcp6"):
        path = Path("/proc/net") / table
        if not path.exists():
            continue
        for row in path.read_text().splitlines()[1:]:
            fields = row.split()
            address, number = fields[1].split(":")
            if fields[3] != "0A" or int(number, 16) != port:
                continue
            if f"socket:[{fields[9]}]" not in sockets:
                raise SystemExit(f"Port {port} belongs to another process")
            if loopback and (table != "tcp" or address != "0100007F"):
                raise SystemExit(f"Backend {port} must listen only on 127.0.0.1")
            found = True
    if not found:
        raise SystemExit(f"PID {pid} is not listening on port {port}")


def probe(base, options, maintenance=False):
    result = subprocess.check_output(["curl", "--silent", "--show-error", "--noproxy", "*",
        "--max-time", "5", *options, "-w", "\\n%{http_code}", base + "/api/trpc/ping"])
    body, status = result.rsplit(b"\n", 1)
    if maintenance:
        ok = status == b"503" and body == b"FDE maintenance"
    else:
        ok = status == b"200" and json.loads(body)["result"]["data"]["json"]["ok"] is True
    if not ok:
        raise SystemExit(f"Unexpected FDE health response on {base}: {status!r}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["backend", "live", "maintenance"])
    parser.add_argument("--app-pid", type=int)
    parser.add_argument("--gateway-pid", type=int)
    args = parser.parse_args()
    if args.mode != "maintenance":
        if not args.app_pid or args.app_pid < 1:
            parser.error("--app-pid must be the FDE backend PID")
        port = int(os.environ["FDE_APP_PORT"])
        check_listener(args.app_pid, port, True)
        probe(f"http://127.0.0.1:{port}", [])
    if args.mode != "backend":
        if not args.gateway_pid or args.gateway_pid < 1:
            parser.error("--gateway-pid must be the dedicated Caddy PID")
        port = int(os.environ["FDE_HTTPS_PORT"])
        ip = os.environ["FDE_PUBLIC_IP"]
        check_listener(args.gateway_pid, port, False)
        options = ["--connect-to", f"{ip}:{port}:127.0.0.1:{port}"]
        if os.environ.get("FDE_CA_FILE"):
            options += ["--cacert", os.environ["FDE_CA_FILE"]]
        probe(f"https://{ip}:{port}", options, args.mode == "maintenance")


if __name__ == "__main__":
    main()
