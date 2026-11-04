"""Validate two bounded report frames after the isolated container stops."""
import base64
import json
import os
import pathlib

output = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-test-reports"
output.mkdir(exist_ok=False)
log = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-checks.log"
if log.exists():
    with log.open("rb") as source:
        while True:
            line = source.readline(3 * 1024 * 1024)
            if not line:
                break
            if len(line) >= 3 * 1024 * 1024:
                raise ValueError("Oversized report/log line")
            if not line.startswith(b"FDE_REPORT "):
                continue
            prefix, name, encoded = line.strip().split(b" ", 2)
            if name not in (b"coverage-summary.json", b"browser-results.json"):
                raise ValueError("Unexpected report name")
            data = base64.b64decode(encoded, validate=True)
            if len(data) > 2 * 1024 * 1024 or not isinstance(json.loads(data), dict):
                raise ValueError("Invalid report")
            with (output / name.decode("ascii")).open("xb") as target:
                target.write(data)
            print(f"Retained synthetic test report: {name.decode('ascii')}")
