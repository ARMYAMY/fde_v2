import base64
import hashlib
import json
import unittest
from report_frames import ReportFrames, MAX_BYTES


def encoded(data):
    name = b"project-parity-review.json"
    body = base64.b64encode(data)
    parts = [body[i:i+2048] for i in range(0, len(body), 2048)]
    return [b"FDE_REPORT_BEGIN " + name + b" " + str(len(data)).encode() + b" " + hashlib.sha256(data).hexdigest().encode()] + [
        b"FDE_REPORT_PART " + name + b" " + str(i).encode() + b" " + part for i, part in enumerate(parts)
    ] + [b"FDE_REPORT_END " + name + b" " + str(len(parts)).encode()]


class TransportTests(unittest.TestCase):
    def test_near_limit_report_uses_short_lines_and_roundtrips(self):
        data = json.dumps({"synthetic": "x" * (MAX_BYTES - 32)}).encode()
        frames = encoded(data)
        self.assertLess(max(map(len, frames)), 2300)
        decoder = ReportFrames()
        results = [result for line in frames if (result := decoder.feed(line))]
        self.assertEqual(results, [(b"project-parity-review.json", data)])

    def test_unknown_filename_rejected(self):
        with self.assertRaises(ValueError):
            ReportFrames().feed(encoded(b"{}")[0].replace(b"project-parity-review.json", b"../escape.json"))

    def test_missing_chunk_rejected(self):
        frames = encoded(json.dumps({"v": "x" * 4000}).encode())
        decoder = ReportFrames()
        decoder.feed(frames[0])
        with self.assertRaises(ValueError):
            decoder.feed(frames[2])

    def test_checksum_tampering_rejected(self):
        frames = encoded(b"{}")
        frames[0] = frames[0][:-64] + b"0" * 64
        decoder = ReportFrames()
        with self.assertRaises(ValueError):
            for line in frames:
                decoder.feed(line)

    def test_duplicate_report_rejected(self):
        decoder = ReportFrames()
        frames = encoded(b"{}")
        for line in frames:
            decoder.feed(line)
        with self.assertRaises(ValueError):
            decoder.feed(frames[0])

    def test_declared_size_and_frame_limits(self):
        for line in [b"FDE_REPORT_BEGIN project-parity-review.json 2097153 " + b"0" * 64, b"FDE_REPORT_PART " + b"x" * 2400]:
            with self.assertRaises(ValueError):
                ReportFrames().feed(line)


if __name__ == "__main__":
    unittest.main()
