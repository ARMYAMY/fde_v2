"""Keep exact report bytes for the collector, avoid megabyte console lines."""
import sys
import json
import time


def stream(source, console, retained):
    started = time.monotonic()
    stats = dict(retainedBytes=0, reportFrames=0, oversizedConsoleLines=0)
    while True:
        line = source.readline(6 * 1024 * 1024)
        if not line:
            return {**stats, "elapsedSeconds": round(time.monotonic() - started, 3)}
        limit = (6 if line.startswith(b"FDE_REPORT ") else 3) * 1024 * 1024
        if len(line) >= limit:
            raise ValueError("Oversized CI log line")
        retained.write(line)
        stats["retainedBytes"] += len(line)
        retained.flush()
        if line.startswith(b"FDE_REPORT "):
            stats["reportFrames"] += 1
            console.write(b"FDE_REPORT retained in runner log (payload omitted from console)\n")
        elif len(line) > 16384:
            stats["oversizedConsoleLines"] += 1
            console.write(line[:16384] + b"\n[console line truncated; full bytes retained]\n")
        else:
            console.write(line)
        console.flush()


if __name__ == "__main__":
    with open(sys.argv[1], "xb") as retained:
        stats = stream(sys.stdin.buffer, sys.stdout.buffer, retained)
    print("FDE_LOG_SUMMARY " + json.dumps(stats, sort_keys=True), flush=True)
