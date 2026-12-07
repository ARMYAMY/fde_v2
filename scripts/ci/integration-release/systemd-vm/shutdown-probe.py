"""CI-only real packaged summary job; replace only its model HTTP boundary."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def main():
    mode, directory = sys.argv[1:]
    root = Path(directory)
    runner = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    assert os.environ.get("GITHUB_ACTIONS") == "true" and os.geteuid() == 0
    assert root.is_absolute() and root.parent == runner and root.name.startswith("fde-mount-vm.")
    assert root.resolve(strict=True) == root and mode in {"serve", "prepare", "running", "expire", "done"}
    marker, receipt = root / "model-request", root / "hang-job.json"
    if mode == "serve":
        class Model(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                assert self.path == "/v1/chat/completions"
                size = int(self.headers.get("Content-Length", "0"))
                assert 0 < size < 2_000_000
                self.rfile.read(size)  # Synthetic prompt only; never retain it or the auth header.
                try:
                    with marker.open("x") as stream:
                        stream.write("first-request-blocked\n")
                except FileExistsError:
                    summary = dict(objective="Synthetic recovered summary", **{key: [] for key in (
                        "currentProgress", "confirmedRequirements", "confirmedDecisions", "currentTasks",
                        "risksAndBlockers", "stakeholders", "nextActions")})
                    body = json.dumps({"choices": [{"message": {"content": json.dumps(summary)}}]}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                # Longer than the unchanged production 25s shutdown budget.
                threading.Event().wait(120)

        ThreadingHTTPServer(("127.0.0.1", 18081), Model).serve_forever()
        return
    database = Path("/data/fde/environments/integration/data/db/fde_training.db")
    assert database.is_file() and database.resolve(strict=True) == database
    with sqlite3.connect(str(database), timeout=5) as db:
        db.row_factory = sqlite3.Row
        if mode == "prepare":
            saved = json.loads((root / "receipt.json").read_text())
            revision = db.execute("SELECT memory_revision FROM projects WHERE id=?", (saved["projectId"],)).fetchone()[0]
            now = int(time.time())
            row = db.execute("""INSERT INTO background_jobs(job_type,business_key,payload_json,status,attempts,max_attempts,
                available_at,created_at,updated_at,created_by) VALUES(?,?,?,'pending',0,5,?,?,?,?) RETURNING id""",
                ("project_summary_generate", "vm-shutdown-summary", json.dumps(dict(projectId=saved["projectId"], memoryRevision=revision)),
                 now, now, now, saved["ownerId"])).fetchone()
            with receipt.open("x") as stream:
                json.dump(dict(jobId=row[0], projectId=saved["projectId"], revision=revision), stream)
            return
        saved = json.loads(receipt.read_text())
        job = db.execute("SELECT status,attempts,run_token,locked_at FROM background_jobs WHERE id=?", (saved["jobId"],)).fetchone()
        if mode == "running":
            assert marker.is_file() and job["status"] == "running" and job["attempts"] == 1 and job["run_token"]
            with (root / "hang-token").open("x") as stream:
                stream.write(job["run_token"])
        elif mode == "expire":
            assert job["status"] == "running" and job["attempts"] == 1
            assert job["run_token"] == (root / "hang-token").read_text()
            # Only this synthetic job, after the old unit and cgroup have exited.
            assert db.execute("UPDATE background_jobs SET locked_at=0 WHERE id=? AND run_token=?",
                              (saved["jobId"], job["run_token"])).rowcount == 1
        else:
            assert job["status"] == "done" and job["attempts"] == 2 and job["run_token"] is None
            summaries = db.execute("SELECT status,summary_json FROM project_summaries WHERE project_id=? AND memory_revision=?",
                                   (saved["projectId"], saved["revision"])).fetchall()
            assert len(summaries) == 1 and summaries[0]["status"] == "done"
            assert json.loads(summaries[0]["summary_json"])["objective"] == "Synthetic recovered summary"


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Do not print SQL, model payloads, headers or arbitrary exception text.
        sys.exit("FDE_SHUTDOWN_PROBE_FAILED " + type(error).__name__)
