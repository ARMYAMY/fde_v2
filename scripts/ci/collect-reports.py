"""Collect two bounded regular JSON leaves after the test container stops."""
import json
import os
import pathlib
import subprocess
import tarfile

output = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-test-reports"
output.mkdir(exist_ok=False)
for name in ("coverage-summary.json", "browser-results.json"):
    child = subprocess.Popen(["docker", "cp", f"fde-checks:/scratch/reports/{name}", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    data = None
    try:
        with tarfile.open(fileobj=child.stdout, mode="r|") as archive:
            entries = 0
            for entry in archive:
                entries += 1
                if entries != 1 or entry.name != name or not entry.isfile() or entry.issym() or entry.islnk() or entry.size > 2 * 1024 * 1024:
                    raise ValueError("Unexpected report archive entry")
                stream = archive.extractfile(entry)
                data = stream.read(entry.size + 1)
                if len(data) != entry.size:
                    raise ValueError("Report changed size")
                json.loads(data)
    except (tarfile.ReadError, EOFError):
        data = None
    finally:
        child.wait(timeout=15)
    if child.returncode == 0 and data is not None:
        with (output / name).open("xb") as target:
            target.write(data)
        print(f"Retained synthetic test report: {name}")
