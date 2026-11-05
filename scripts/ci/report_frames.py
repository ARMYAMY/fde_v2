"""Bounded short-line transport; no paths or writes are accepted from test code."""
import base64
import hashlib
import json
import re

NAMES = {b"coverage-summary.json", b"browser-results.json", b"frontend-type-report.json", b"project-parity-review.json"}
MAX_BYTES = 2 * 1024 * 1024


class ReportFrames:
    def __init__(self):
        self.pending = {}
        self.finished = set()

    def feed(self, line):
        if not line.startswith(b"FDE_REPORT_"):
            return None
        if len(line) > 2300:
            raise ValueError("Oversized report frame")
        fields = line.strip().split(b" ")
        if len(fields) < 3 or fields[1] not in NAMES:
            raise ValueError("Unexpected report name")
        kind, name = fields[:2]
        if name in self.finished:
            raise ValueError("Duplicate report")
        if kind == b"FDE_REPORT_BEGIN":
            if len(fields) != 4 or name in self.pending or not re.fullmatch(rb"[0-9a-f]{64}", fields[3]):
                raise ValueError("Invalid report header")
            size = int(fields[2])
            if not 0 < size <= MAX_BYTES:
                raise ValueError("Report exceeds size limit")
            self.pending[name] = {"size": size, "hash": fields[3].decode(), "parts": []}
            return None
        if name not in self.pending:
            raise ValueError("Missing report header")
        report = self.pending[name]
        parts = report["parts"]
        if kind == b"FDE_REPORT_PART":
            if len(fields) != 4 or int(fields[2]) != len(parts) or not 0 < len(fields[3]) <= 2048:
                raise ValueError("Invalid report sequence")
            if (len(parts) * 2048 + len(fields[3])) > 4 * ((report["size"] + 2) // 3):
                raise ValueError("Report exceeds declared length")
            parts.append(fields[3])
            return None
        if kind != b"FDE_REPORT_END" or len(fields) != 3 or int(fields[2]) != len(parts):
            raise ValueError("Invalid report end")
        data = base64.b64decode(b"".join(parts), validate=True)
        if len(data) != report["size"] or hashlib.sha256(data).hexdigest() != report["hash"]:
            raise ValueError("Report checksum mismatch")
        if not isinstance(json.loads(data), dict):
            raise ValueError("Invalid report JSON")
        del self.pending[name]
        self.finished.add(name)
        return name, data
