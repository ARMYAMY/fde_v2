"""Read-only snapshot of the hotel's TCP listeners. Run with visibility of listener PIDs."""
import argparse
import json
from pathlib import Path
import re
import subprocess

PORTS = (443, 18898, 18899)


def snapshot():
    result = []
    for port in PORTS:
        rows = subprocess.check_output(["ss", "-H", "-O", "-ltnpe", "sport = :" + str(port)], text=True).splitlines()
        if not rows:
            raise SystemExit(f"Hotel port {port} is not listening")
        for row in rows:
            pids = sorted(set(re.findall(r"pid=(\d+)", row)))
            inode = re.search(r"\bino:(\d+)", row)
            if not pids or not inode:
                raise SystemExit(f"Cannot identify the listener on {port}")
            owners = []
            for pid in pids:
                stat = Path("/proc", pid, "stat").read_text()
                owners.append([int(pid), int(stat.rsplit(")", 1)[1].split()[19])])
            result.append([port, row.split()[3], int(inode[1]), owners])
    return sorted(result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compare", type=Path)
    args = parser.parse_args()
    current = snapshot()
    if args.compare:
        if json.loads(args.compare.read_text()) != current:
            raise SystemExit("Hotel listener identity changed; pause the FDE cutover")
        print("PASS hotel listener identities")
    else:
        print(json.dumps(current))
