"""Keep exact report bytes for the collector, avoid megabyte console lines."""
import sys


def stream(source, console, retained):
    while True:
        line = source.readline(3 * 1024 * 1024)
        if not line:
            return
        if len(line) >= 3 * 1024 * 1024:
            raise ValueError("Oversized CI log line")
        retained.write(line)
        retained.flush()
        if line.startswith(b"FDE_REPORT "):
            console.write(b"FDE_REPORT retained in runner log (payload omitted from console)\n")
        elif len(line) > 16384:
            console.write(line[:16384] + b"\n[console line truncated; full bytes retained]\n")
        else:
            console.write(line)
        console.flush()


if __name__ == "__main__":
    with open(sys.argv[1], "xb") as retained:
        stream(sys.stdin.buffer, sys.stdout.buffer, retained)
