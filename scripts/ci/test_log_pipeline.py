"""Exercise the actual shell pipe with a large report and nonzero producer exits."""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest


class LogPipeline(unittest.TestCase):
    def bash(self):
        found = shutil.which("bash")
        if found:
            return found
        # Git for Windows ships Bash even when it is not on PATH.
        git = shutil.which("git")
        if git:
            for candidate in (Path(git).parent.parent / "bin/bash.exe", Path(git).parent.parent / "usr/bin/bash.exe"):
                if candidate.is_file():
                    return str(candidate)
        raise RuntimeError("Bash is required to verify the real CI pipefail contract")

    def exercise(self, code):
        # Keep fixtures: no scripted filesystem cleanup.
        root = Path(tempfile.mkdtemp(prefix="fde-log-pipe-"))
        producer = root / "producer.py"
        producer.write_text("""import base64,json,sys
payload=json.dumps({'stats':dict(expected=1,unexpected=0,skipped=0,flaky=0),'padding':'x'*3200000}).encode()
sys.stdout.buffer.write(b'FDE_LANE_PASSED browser\\nFDE_REPORT browser-results.json '+base64.b64encode(payload)+b'\\n')
raise SystemExit(int(sys.argv[1]))
""", encoding="utf-8")
        retained = root / "fde-checks.log"
        env = dict(os.environ, PYTHONUTF8="1", FDE_PIPE_PYTHON=Path(sys.executable).as_posix(),
                   FDE_PIPE_PRODUCER=producer.as_posix(), FDE_PIPE_STREAM=Path(__file__).with_name("stream-log.py").resolve().as_posix(),
                   FDE_PIPE_LOG=retained.as_posix(), FDE_PIPE_EXIT=str(code))
        command = 'set -euo pipefail; "$FDE_PIPE_PYTHON" "$FDE_PIPE_PRODUCER" "$FDE_PIPE_EXIT" | "$FDE_PIPE_PYTHON" "$FDE_PIPE_STREAM" "$FDE_PIPE_LOG"'
        started = time.monotonic()
        result = subprocess.run([self.bash(), "-c", command], env=env, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, code, result.stderr.decode(errors="replace"))
        self.assertLess(len(result.stdout), 2048)
        frame = next(line for line in retained.read_bytes().splitlines() if line.startswith(b"FDE_REPORT "))
        data = json.loads(base64.b64decode(frame.split(b" ", 2)[2], validate=True))
        self.assertEqual(data["padding"], "x" * 3200000)
        self.assertEqual(data["stats"]["expected"], 1)
        summary = json.loads(next(line for line in result.stdout.splitlines() if line.startswith(b"FDE_LOG_SUMMARY ")).split(b" ", 1)[1])
        self.assertEqual(summary["reportFrames"], 1)
        self.assertGreater(summary["retainedBytes"], 4200000)
        print(f"LOG_PIPELINE_PROFILE exit={code} elapsedSeconds={time.monotonic()-started:.3f} consoleBytes={len(result.stdout)} retainedBytes={summary['retainedBytes']}")
        return root, retained

    def test_large_report_and_real_collector(self):
        root, _ = self.exercise(0)
        result = subprocess.run([sys.executable, str(Path(__file__).with_name("collect-reports.py"))],
                                env=dict(os.environ, PYTHONUTF8="1", RUNNER_TEMP=str(root), FDE_CI_LANE="browser",
                                         GITHUB_STEP_SUMMARY=str(root / "summary.md")), capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))

    def test_failed_producer_stays_failed_despite_complete_report(self):
        self.exercise(23)


if __name__ == "__main__":
    unittest.main()
