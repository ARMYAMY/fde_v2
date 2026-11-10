"""Read-only Linux FDE cutover checks. Supply PIDs from the FDE service manager."""
import argparse
import hashlib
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


def fetch(url, options):
    result = subprocess.check_output(["curl", "-q", "--silent", "--show-error", "--noproxy", "*",
        "--max-time", "5", *options, "-w", "\\n%{http_code}", url])
    body, status = result.rsplit(b"\n", 1)
    return body, status


def probe(base, options, maintenance=False):
    body, status = fetch(base + "/api/trpc/ping", options)
    if maintenance:
        ok = status == b"503" and body == b"FDE maintenance"
    else:
        ok = status == b"200" and json.loads(body)["result"]["data"]["json"]["ok"] is True
    if not ok:
        raise SystemExit(f"Unexpected FDE health response on {base}: {status!r}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["backend", "live", "maintenance", "public", "free-backend", "free-gateway"])
    parser.add_argument("--app-pid", type=int)
    parser.add_argument("--gateway-pid", type=int)
    parser.add_argument("--manifest", type=Path, help="expected release-manifest.json")
    args = parser.parse_args()
    if args.mode.startswith("free-"):
        gateway = args.mode == "free-gateway"
        port = 18890 if gateway else 18990
        # Include IPv4/IPv6 on all addresses; Caddy may also use UDP for HTTP/3.
        for flags in (["-ltn", "-aun"] if gateway else ["-ltn"]):
            if subprocess.check_output(["ss", "-H", flags, f"sport = :{port}"]).strip():
                raise SystemExit(f"Port {port} is in use; leaving its owner alone")
        return
    ca = os.environ.get("FDE_CA_FILE")
    tls = ["--cacert", ca] if ca else []
    if args.mode == "public":
        if not args.manifest:
            parser.error("public requires --manifest")
        base = f"https://{os.environ['FDE_PUBLIC_IP']}:{os.environ['FDE_HTTPS_PORT']}"
        expected = json.loads(args.manifest.read_text())["files"]["public/index.html"]
        body, status = fetch(base + "/", tls)
        if status != b"200" or hashlib.sha256(body).hexdigest() != expected:
            raise SystemExit("Public homepage does not match the expected release")
        probe(base, tls)
        print("PASS HTTPS certificate, release homepage and application health")
        return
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
        options += tls
        probe(f"https://{ip}:{port}", options, args.mode == "maintenance")


if __name__ == "__main__":
    main()
