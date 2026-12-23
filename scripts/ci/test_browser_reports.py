"""Synthetic report fixtures only; no app, credentials or network.

Fixture directories are intentionally retained (no scripted bulk deletion).
"""
import base64
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("browser_evidence", HERE / "browser_evidence.py")
evidence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evidence)
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9V0AAAAASUVORK5CYII=")


def fixture():
    return Path(tempfile.mkdtemp(prefix="fde-browser-report-"))


def report(attachment, failed=False):
    return {"stats": dict(expected=1, unexpected=int(failed), skipped=0, flaky=0),
            "errors": [{"message": "synthetic failure"}] if failed else [],
            "suites": [{"specs": [{"tests": [{"results": [{"status": "failed" if failed else "passed",
                                                          "attachments": [attachment]}]}]}]}]}


def image(data=PNG, name="screenshots/shot-0001.png"):
    return dict(path=name, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())


def archive(data=PNG, name="./shot-0001.png", kind=tarfile.REGTYPE):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as target:
        root = tarfile.TarInfo(".")
        root.type = tarfile.DIRTYPE
        target.addfile(root)
        member = tarfile.TarInfo(name)
        member.type = kind
        member.size = len(data) if kind == tarfile.REGTYPE else 0
        member.linkname = "/etc/passwd" if kind == tarfile.SYMTYPE else ""
        target.addfile(member, io.BytesIO(data) if kind == tarfile.REGTYPE else None)
    stream.seek(0)
    return stream


class SplitBrowserReport(unittest.TestCase):
    def test_shards_require_matching_plan_and_material_only_once(self):
        def collect(shard, material=0, **change):
            root = fixture()
            stats = dict(expected=2 + material, unexpected=0, skipped=0, flaky=0)
            plan = dict(scope="library", shard=shard, selected=5, assigned=2)
            value = {"stats": stats, "fdePlan": {**plan, **change}}
            if material:
                value["fdeMaterialRun"] = {"stats": dict(stats, expected=material)}
            source = b"FDE_LANE_PASSED browser\nFDE_REPORT browser-results.json "
            (root / "fde-checks.log").write_bytes(source + base64.b64encode(json.dumps(value).encode()) + b"\n")
            env = dict(os.environ, RUNNER_TEMP=str(root), FDE_CI_LANE="browser",
                       FDE_BROWSER_SCOPE="library", FDE_BROWSER_SHARD=shard, GITHUB_STEP_SUMMARY=str(root / "summary.md"))
            return subprocess.run([sys.executable, str(HERE / "collect-reports.py")],
                                  env=env, capture_output=True, timeout=10).returncode

        self.assertEqual(collect("1", 4), 0)
        self.assertEqual(collect("2"), 0)
        self.assertNotEqual(collect("1"), 0)
        self.assertNotEqual(collect("2", 4), 0)
        self.assertNotEqual(collect("2", assigned=1), 0)
        self.assertNotEqual(collect("2", scope="risk"), 0)
        self.assertNotEqual(collect("3"), 0)

    def split(self, original, root=None):
        root = root or fixture()
        source = root / "browser-results.json"
        source.write_text(json.dumps(original), encoding="utf-8")
        script = ("const {separateScreenshots}=await import(process.argv[1]);"
                  "separateScreenshots(process.argv[2],process.argv[3],process.argv[4]);")
        done = subprocess.run(["node", "--input-type=module", "-e", script,
                               (HERE / "browser-report.mjs").as_uri(), str(source), str(root / "images"), str(root)],
                              capture_output=True, text=True, timeout=20)
        return done, root, json.loads(source.read_text())

    def test_large_inline_image_moves_without_changing_result(self):
        data = PNG + b"x" * (4 * 1024 * 1024)
        original = report(dict(name="existing attach call", contentType="image/png", body=base64.b64encode(data).decode()))
        done, root, result = self.split(original)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertLess((root / "browser-results.json").stat().st_size, 4096)
        self.assertEqual((root / "images/shot-0001.png").read_bytes(), data)
        self.assertEqual(result["stats"], original["stats"])
        self.assertEqual(result["fdeScreenshots"], [image(data)])
        attachment = result["suites"][0]["specs"][0]["tests"][0]["results"][0]["attachments"][0]
        self.assertEqual(attachment, dict(name="existing attach call", contentType="image/png", path="screenshots/shot-0001.png"))

    def test_failed_run_keeps_error_and_status(self):
        original = report(dict(name="failure", contentType="image/png", body=base64.b64encode(PNG).decode()), failed=True)
        done, _, result = self.split(original)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(result["errors"], original["errors"])
        self.assertEqual(result["stats"], original["stats"])
        self.assertEqual(result["suites"][0]["specs"][0]["tests"][0]["results"][0]["status"], "failed")

    def test_file_attachment_and_nonimage_text(self):
        root = fixture()
        png = root / "fixture.png"
        png.write_bytes(PNG)
        original = report(dict(name="file", contentType="image/png", path=str(png)))
        attachments = original["suites"][0]["specs"][0]["tests"][0]["results"][0]["attachments"]
        text = dict(name="details", contentType="text/plain", body=base64.b64encode(b"test detail").decode())
        attachments.append(text)
        done, _, result = self.split(original, root)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(result["suites"][0]["specs"][0]["tests"][0]["results"][0]["attachments"][1], text)

    def test_empty_and_invalid_encoding(self):
        done, _, result = self.split({"stats": dict(expected=1, unexpected=0, skipped=0, flaky=0)})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(result["fdeScreenshots"], [])
        done, _, _ = self.split(report(dict(contentType="image/png", body="not base64!")))
        self.assertNotEqual(done.returncode, 0)

    def test_source_path_cannot_escape_test_output(self):
        outside = fixture() / "outside.png"
        outside.write_bytes(PNG)
        done, _, _ = self.split(report(dict(contentType="image/png", path=str(outside))))
        self.assertNotEqual(done.returncode, 0)


class CollectBrowserEvidence(unittest.TestCase):
    def test_independent_material_run_retains_real_counts_errors_and_unique_images(self):
        root = fixture()
        main = report(dict(contentType="image/png", path="screenshots/shot-0001.png"))
        main.update(fdeScreenshots=[image()], stats=dict(expected=2, unexpected=0, skipped=0, flaky=0, duration=12))
        material = report(dict(contentType="image/png", body=base64.b64encode(PNG).decode()), failed=True)
        material["stats"]["duration"] = 3
        (root / "main.json").write_text(json.dumps(main))
        (root / "material.json").write_text(json.dumps(material))
        (root / "images").mkdir()
        (root / "images/shot-0001.png").write_bytes(PNG)
        script = ("const {appendMaterialBrowserReport}=await import(process.argv[1]);"
                  "appendMaterialBrowserReport(...process.argv.slice(2));")
        done = subprocess.run(["node", "--input-type=module", "-e", script, (HERE / "material-browser-report.mjs").as_uri(),
                               str(root / "main.json"), str(root / "material.json"), str(root / "images"), str(root)],
                              capture_output=True, text=True, timeout=20)
        self.assertEqual(done.returncode, 0, done.stderr)
        combined = json.loads((root / "main.json").read_text())
        self.assertEqual(combined["stats"], dict(expected=3, unexpected=1, skipped=0, flaky=0, duration=15))
        self.assertEqual(combined["errors"], material["errors"])
        self.assertEqual(len(combined["suites"]), 2)
        self.assertEqual([value["path"] for value in combined["fdeScreenshots"]], ["screenshots/shot-0001.png", "screenshots/shot-0002.png"])
        self.assertEqual((root / "images/shot-0002.png").read_bytes(), PNG)

    def test_regular_screenshot_preserved(self):
        root = fixture()
        self.assertEqual(evidence.retain_screenshots({"fdeScreenshots": [image()]}, root, archive()), 1)
        self.assertEqual((root / image()["path"]).read_bytes(), PNG)

    def test_no_screenshots_needs_no_docker(self):
        with patch.object(subprocess, "Popen", side_effect=AssertionError("No docker required")):
            self.assertEqual(evidence.retain_screenshots({"fdeScreenshots": []}, fixture()), 0)

    def test_bad_archives_rejected(self):
        for stream in (archive(name="../../outside.png"), archive(kind=tarfile.SYMTYPE), archive(data=PNG + b"changed"),
                       archive(data=b"x" * len(PNG)), io.BytesIO(b"not a tar")):
            with self.subTest(), self.assertRaises((ValueError, tarfile.TarError)):
                evidence.retain_screenshots({"fdeScreenshots": [image()]}, fixture(), stream)

    def test_missing_hash_mismatch_and_duplicate_rejected(self):
        for images in ([image(name="../../escape.png")], [image(), image()], [dict(image(), sha256="a" * 64)]):
            with self.subTest(), self.assertRaises(ValueError):
                evidence.retain_screenshots({"fdeScreenshots": images}, fixture(), archive())
        empty = io.BytesIO()
        with tarfile.open(fileobj=empty, mode="w"):
            pass
        empty.seek(0)
        with self.assertRaises(ValueError):
            evidence.retain_screenshots({"fdeScreenshots": [image()]}, fixture(), empty)

    def test_inline_images_cannot_bypass_split(self):
        with self.assertRaises(ValueError):
            evidence.retain_screenshots(report(dict(contentType="image/png", body=base64.b64encode(PNG).decode())), fixture())

    def test_collector_retains_failed_run_evidence_but_still_fails(self):
        # Exercise the real collector with its docker byte source replaced only.
        root = fixture()
        value = report(dict(name="failed", contentType="image/png", path=image()["path"]), failed=True)
        value["fdeScreenshots"] = [image()]
        frame = b"FDE_REPORT browser-results.json " + base64.b64encode(json.dumps(value).encode()) + b"\n"
        (root / "fde-checks.log").write_bytes(frame)  # no completion marker
        env = dict(RUNNER_TEMP=str(root), FDE_CI_LANE="browser", GITHUB_STEP_SUMMARY=str(root / "summary.md"))
        original = evidence.retain_screenshots
        def copy_from_fixture(result, output):
            return original(result, output, archive())
        with patch.dict(os.environ, env), patch.dict("sys.modules", {"browser_evidence": evidence}), \
                patch.object(evidence, "retain_screenshots", side_effect=copy_from_fixture):
            with self.assertRaisesRegex(ValueError, "Missing lane completion"):
                runpy.run_path(str(HERE / "collect-reports.py"), run_name="__main__")
        self.assertEqual((root / "fde-test-reports" / image()["path"]).read_bytes(), PNG)
        self.assertIn("失败 **1**", (root / "summary.md").read_text())


if __name__ == "__main__":
    unittest.main()
