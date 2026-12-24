import importlib.util
import base64
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import scope


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gate = load("check-results")
transport = load("stream-log")
source_policy = load("source-policy")


class SourceIdentity(unittest.TestCase):
    def test_vm_caller_allowlist_preserves_standalone_and_validated_parent_only(self):
        source_policy.validate_vm_workflow("Isolated integration runtime package", False)
        source_policy.validate_vm_workflow("Isolated test foundation", True)
        for workflow, flag in [("Isolated test foundation",False),("other workflow",True),("",True),("Isolated test foundation","true")]:
            with self.assertRaises(ValueError):
                source_policy.validate_vm_workflow(workflow, flag)

    def test_called_manual_ci_candidate_can_be_unmerged_but_must_match(self):
        source_policy.validate_source("workflow_dispatch", "a"*40, "a"*40, "a"*40, True, lambda _: False)
        for commit, requested, candidate in [("b"*40,"a"*40,"a"*40),("a"*40,"b"*40,"a"*40),("a"*40,"a"*40,"b"*40)]:
            with self.assertRaises(ValueError):
                source_policy.validate_source("workflow_dispatch", commit, requested, candidate, True, lambda _: True)

    def test_standalone_manual_package_still_requires_reviewed_dev_source(self):
        with self.assertRaises(ValueError):
            source_policy.validate_source("workflow_dispatch", "a"*40, "a"*40, "b"*40, False, lambda _: False)
        source_policy.validate_source("workflow_dispatch", "a"*40, "a"*40, "b"*40, False, lambda _: True)
        with self.assertRaises(ValueError):
            source_policy.validate_source("workflow_dispatch", "a"*40, "a"*8, "a"*40, False, lambda _: True)

    def test_automatic_candidate_is_exact_and_invalid_mode_rejected(self):
        source_policy.validate_source("pull_request", "a"*40, "", "a"*40, False, lambda _: False)
        with self.assertRaises(ValueError):
            source_policy.validate_source("pull_request", "b"*40, "", "a"*40, False, lambda _: True)
        with self.assertRaises(ValueError):
            source_policy.validate_source("workflow_dispatch", "a"*40, "a"*40, "a"*40, "true", lambda _: True)


class Rules(unittest.TestCase):
    def classify(self, paths, text="Meeting notes and product descriptions."):
        return scope.classify(paths, lambda _: [text])

    def test_plain_documentation_only(self):
        result = self.classify(["docs/notes/meeting.md", "CHANGELOG.md"])
        self.assertFalse(any(result[k] for k in ("business", "legacy_vm", "package", "package_vm")))

    def test_removed_commands_are_inspected_too(self):
        result = scope.classify(["docs/notes/note.md"], lambda _: ["```sh\npnpm install\n```", "just prose now"])
        self.assertTrue(result["legacy_vm"])

    def test_doc_symlink_and_executable_cannot_take_light_path(self):
        for mode in [b"120000 blob abc\tREADME.md\n", b"100755 blob abc\tREADME.md\n"]:
            with patch.object(scope, "git", return_value=mode), self.assertRaises(ValueError):
                scope.read_blob("a" * 40, "README.md")

    def test_operational_docs_commands_and_unknowns_expand(self):
        for name, text in [("docs/deployment/run.md", "notes"), ("docs/architecture/permission-matrix.md", "notes"),
                           ("tests/README.md", "notes"), ("README.md", "```sh\npnpm test\n```"),
                           ("docs/notes/meeting.md", "Run sudo reboot"), ("unknown/file.txt", "notes"),
                           (".github/workflows/test-foundation.yml", ""), ("pnpm-lock.yaml", ""), ("package.json", "")]:
            with self.subTest(name=name):
                result = self.classify([name], text)
                self.assertTrue(all(result[k] for k in ("business", "legacy_vm", "package", "package_vm")))

    def test_all_code_retains_business_regression(self):
        for name in ["api/core/security/tokens.ts", "api/routers/project.ts", "domain/project/access.ts", "src/pages/Project.tsx", "contracts/project.ts"]:
            with self.subTest(name=name):
                result = self.classify([name])
                self.assertTrue(result["business"])
                self.assertFalse(result["legacy_vm"])

    def test_sensitive_plain_prose_specs_never_take_documentation_light_path(self):
        # Existing identity/module guidance has no shell commands. Its path must
        # still select validation when authentication or shared rules change.
        for name in ["docs/architecture/modules/identity.md", "docs/architecture/module-map.md",
                     "docs/architecture/dependency-rules.md", "docs/authentication.md",
                     "docs/database.md", "docs/shared-contracts.md", "docs/认证规范.md",
                     "docs/数据库规范.md", "docs/共享契约.md"]:
            with self.subTest(name=name):
                result = self.classify([name], "Plain prose specification without executable commands.")
                self.assertTrue(all(result[k] for k in ("business", "legacy_vm", "package", "package_vm")))

    def test_database_and_package_without_mount_changes(self):
        for paths in [["db/bootstrap/steps/004.sql"], ["scripts/ci/integration-release/build.mjs"],
                      ["src/image.tsx", "db/schema.ts", "scripts/ci/integration-release/policy.mjs"]]:
            result = self.classify(paths)
            self.assertTrue(result["business"] and result["package"])
            self.assertFalse(result["legacy_vm"] or result["package_vm"])

    def test_production_startup_and_runtime_config_keep_real_deployment_checks(self):
        for name in ["api/boot.ts", "api/lib/env.ts", "api/lib/vite.ts"]:
            with self.subTest(name=name):
                result = self.classify([name])
                self.assertTrue(all(result[k] for k in ("business", "legacy_vm", "package", "package_vm")))

    def test_service_mount_and_legacy_rehearsals_are_selected(self):
        for name in ["deploy/integration-systemd/fde.service", "scripts/ci/integration-release/systemd-vm/run.sh"]:
            result = self.classify([name])
            self.assertTrue(result["package_vm"] and result["package"])
        for name in ["deploy/https/systemd/fde.service", "tests/systemd-guest.py", "scripts/ci/build-release.mjs"]:
            self.assertTrue(self.classify([name])["legacy_vm"])

    def test_new_nginx_keeps_new_vm_without_selecting_caddy(self):
        result = self.classify(["deploy/integration-nginx/render.py"])
        self.assertTrue(result["business"] and result["package"] and result["package_vm"])
        self.assertFalse(result["legacy_vm"])

    def test_known_operational_docs_keep_mapped_package_commands(self):
        for name, expected in scope.DEPLOYMENT_DOC_LANES.items():
            with self.subTest(name=name):
                result = self.classify([name], "```bash\nnode tools/bootstrap/cli.mjs verify\n```\n")
                self.assertEqual({k for k in ("business", "package", "package_vm", "legacy_vm") if result[k]}, set(expected))
                self.assertTrue(result["business"] and result["package"])

    def test_new_service_commands_in_any_doc_version_require_new_vm(self):
        name = "docs/deployment/workspace-worker-stop.md"
        for command in ["sudo systemctl restart fde-integration.service", "nginx -t", "mount /dev/fixture /data"]:
            for contents in [["Worker contract", command], [command, "Worker contract"]]:
                result = scope.classify([name], lambda _: contents)
                self.assertTrue(result["business"] and result["package"] and result["package_vm"])
                self.assertFalse(result["legacy_vm"])

    def test_new_vm_script_references_in_both_versions_and_encoded_paths_require_vm(self):
        for name in ["docs/deployment/integration-release.md", "docs/deployment/database-bootstrap.md",
                     "docs/deployment/workspace-worker-stop.md"]:
            for command in ["bash scripts/ci/integration-release/systemd-vm/run.sh",
                            "bash scripts/ci/integration-release/systemd-vm/entry.sh",
                            "scripts%2Fci%2Fintegration-release%2Fsystemd-vm%2Fprobe.py"]:
                for contents in [["Package instructions", command], [command, "Package instructions"]]:
                    with self.subTest(name=name, command=command, contents=contents):
                        result = scope.classify([name], lambda _: contents)
                        self.assertTrue(result["business"] and result["package"] and result["package_vm"])
                        self.assertFalse(result["legacy_vm"])

    def test_real_mapped_docs_and_worker_pr_keep_package_without_unrelated_vms(self):
        repository = Path(__file__).resolve().parents[2]
        for name, expected in scope.DEPLOYMENT_DOC_LANES.items():
            text = (repository / name).read_text(encoding="utf-8")
            result = scope.classify([name], lambda _: [text])
            self.assertEqual({k for k in ("business", "package", "package_vm", "legacy_vm") if result[k]}, set(expected), name)
        result = self.classify(["api/services/workspaceWorker.ts", "docs/deployment/workspace-worker-stop.md",
                                "tests/integration/workspaceWorkerStop.test.ts"])
        self.assertTrue(result["business"] and result["package"])
        self.assertFalse(result["legacy_vm"] or result["package_vm"])

    def test_both_doc_versions_and_legacy_references_expand(self):
        for text in ["systemctl start fde-https-backend.service", "deploy%2Fhttps/systemd", ".github/workflows/test-foundation.yml",
                     "scripts/ci/Dockerfile", "scripts/ci/native-cache.mjs", "caddy validate --config /tmp/gateway"]:
            for versions in [[text, "new integration instructions"], ["old integration instructions", text]]:
                result = scope.classify(["docs/deployment/integration-release.md"], lambda _: versions)
                self.assertTrue(all(result[k] for k in ("business", "package", "package_vm", "legacy_vm")))

    def test_legacy_gateway_configuration_added_or_removed_requires_all_lanes(self):
        # Standalone identifiers may be the only edit in a mapped document.
        # Inspect both PR sides so deleting old instructions cannot waive the VM.
        for name in scope.DEPLOYMENT_DOC_LANES:
            for text in ["FDE_GATEWAY_MODE=maintenance", "FDE_TLS_CONFIG=tls-provided.caddy",
                         "tls-provided.caddy", "tls-internal.caddy", "FDE_ADMIN_SOCKET=/run/example.sock",
                         "FDE_PUBLIC_IP", "FDE_HTTPS_PORT", "FDE_APP_PORT", "FDE_CERT_CHAIN",
                         "FDE_CERT_KEY", "FDE_CA_FILE", "fde_gateway_mode=live",
                         "FDE%5FTLS%5FCONFIG=tls-provided.caddy"]:
                for versions in [[text, "New integration instructions"], ["Old integration instructions", text]]:
                    with self.subTest(name=name, text=text, versions=versions):
                        result = scope.classify([name], lambda _: versions)
                        self.assertTrue(all(result[k] for k in ("business", "package", "package_vm", "legacy_vm")))

    def test_legacy_backend_entry_added_or_removed_requires_all_lanes(self):
        for name in scope.DEPLOYMENT_DOC_LANES:
            for text in ["FDE_BOOT_ENTRY", "FDE_BOOT_ENTRY=/opt/example/old/boot.js",
                         "FDE%5FBOOT%5FENTRY", "FDE%5FBOOT%5FENTRY%3D%2Fopt%2Fexample%2Fold%2Fboot.js",
                         "${FDE_BOOT_ENTRY}", "fde_boot_entry=/opt/example/old/boot.js",
                         "FDE_BIND_HOST=127.0.0.1", "FDE%5FBIND%5FHOST%3D127.0.0.1",
                         "systemctl restart example.service; FDE_BOOT_ENTRY=/opt/example/old/boot.js"]:
                for versions in [[text, "New integration instructions"], ["Old integration instructions", text]]:
                    with self.subTest(name=name, text=text, versions=versions):
                        result = scope.classify([name], lambda _: versions)
                        self.assertTrue(all(result[k] for k in ("business", "package", "package_vm", "legacy_vm")))

    def test_actual_legacy_service_configuration_cannot_escape_doc_checks(self):
        # Extract the external deployment contract, not the classifier's list.
        # A newly introduced service setting must receive a scope decision too.
        import re
        legacy = Path(__file__).resolve().parents[2] / "deploy/https"
        assets = sorted((legacy / "systemd").glob("*.service"))
        assets += [legacy / "Caddyfile", legacy / "tls-provided.caddy", legacy / "check.py"]
        settings = set()
        for asset in assets:
            settings.update(re.findall(r"\bFDE_[A-Z][A-Z0-9_]*\b", asset.read_text(encoding="utf-8")))
        self.assertTrue({"FDE_BOOT_ENTRY", "FDE_BIND_HOST", "FDE_TLS_CONFIG", "FDE_GATEWAY_MODE"} <= settings)
        for name in scope.DEPLOYMENT_DOC_LANES:
            for setting in sorted(settings):
                for versions in [[setting, "New integration instructions"], ["Old integration instructions", setting]]:
                    with self.subTest(name=name, setting=setting, versions=versions):
                        result = scope.classify([name], lambda _: versions)
                        self.assertTrue(all(result[k] for k in ("business", "package", "package_vm", "legacy_vm")))

    def test_chinese_adjacent_legacy_settings_in_both_doc_versions(self):
        settings = ["FDE_BOOT_ENTRY", "FDE_BIND_HOST", "FDE_GATEWAY_MODE", "FDE_TLS_CONFIG",
                    "FDE_ADMIN_SOCKET", "FDE_PUBLIC_IP", "FDE_HTTPS_PORT", "FDE_APP_PORT",
                    "FDE_CERT_CHAIN", "FDE_CERT_KEY", "FDE_CA_FILE"]
        for name in scope.DEPLOYMENT_DOC_LANES:
            for setting in settings:
                for text in [f"回退前请检查{setting}是否指向旧版本。",
                             f"检查{setting.lower()}是否正确", f"检查{setting.replace('_', '%5F')}是否正确"]:
                    for versions in [[text, "New integration instructions"], ["Old integration instructions", text]]:
                        with self.subTest(name=name, text=text, versions=versions):
                            result = scope.classify([name], lambda _: versions)
                            self.assertTrue(all(result[k] for k in ("business", "package", "package_vm", "legacy_vm")))

    def test_longer_ascii_identifiers_do_not_select_legacy_vm(self):
        for name, expected in scope.DEPLOYMENT_DOC_LANES.items():
            for text in ["检查FDE_BOOT_ENTRY_EXTRA是否正确", "检查FDE_BOOT_ENTRY2是否正确",
                         "检查FDE_BOOT_ENTRYx是否正确", "检查XFDE_BOOT_ENTRY是否正确",
                         "检查1FDE_BOOT_ENTRY是否正确", "检查_FDE_BOOT_ENTRY是否正确",
                         "检查FDE%5FBOOT%5FENTRY%5FEXTRA是否正确",
                         "检查FDE_GATEWAY_MODE_EXTRA是否正确", "检查FDE_TLS_CONFIG_EXTRA是否正确"]:
                for versions in [[text, "New integration instructions"], ["Old integration instructions", text]]:
                    with self.subTest(name=name, text=text, versions=versions):
                        result = scope.classify([name], lambda _: versions)
                        self.assertEqual({k for k in ("business", "package", "package_vm", "legacy_vm") if result[k]}, set(expected))

    def test_mixed_changes_union_and_renamed_old_topology_never_shrink(self):
        paths = scope.parse_changes(b"R100\0deploy/https/README.md\0docs/deployment/integration-release.md\0")
        self.assertTrue(self.classify(paths)["legacy_vm"])
        paths = ["docs/deployment/workspace-worker-stop.md", "api/boot.ts", "package.json"]
        self.assertTrue(all(self.classify(paths)[k] for k in ("business", "package", "package_vm", "legacy_vm")))
        self.assertTrue(self.classify(["docs/deployment/database-bootstrap.md", "db/schema.ts"])["package"])
        self.assertTrue(self.classify(["docs/deployment/integration-systemd.md", "deploy/https/Caddyfile"])["legacy_vm"])

    def test_nul_rename_delete_and_unicode_paths(self):
        paths = scope.parse_changes("R100\0db/旧表.ts\0docs/notes/new.md\0D\0api/shared.ts\0".encode())
        self.assertEqual(paths, ["api/shared.ts", "db/旧表.ts", "docs/notes/new.md"])
        self.assertTrue(self.classify(paths)["package"])

    def test_bad_or_truncated_diff_is_rejected(self):
        for raw in [b"M\0file", b"R100\0old\0", b"Q\0file\0", b"M\0../file\0", b"M\0a\nfile\0", b"M\0bad\\file\0", b"M\0\xff\0"]:
            with self.subTest(raw=raw), self.assertRaises((ValueError, UnicodeError)):
                scope.parse_changes(raw)

    def test_empty_unknown_diff_expands(self):
        self.assertTrue(self.classify([])["legacy_vm"])

    def test_scope_error_expands_but_is_invalid(self):
        with patch.object(scope, "complete_diff", side_effect=ValueError("missing objects")):
            result = scope.plan({}, "pull_request", "a" * 40)
        self.assertFalse(result["valid"])
        self.assertTrue(all(result[k] for k in ("business", "legacy_vm", "package", "package_vm")))

    def test_manual_remains_full_and_rollback_only_is_explicit(self):
        self.assertTrue(scope.plan({}, "workflow_dispatch", "a" * 40)["business"])
        result = scope.plan({}, "workflow_dispatch", "a" * 40, True)
        self.assertFalse(result["business"])
        self.assertTrue(result["legacy_vm"])
        self.assertFalse(result["package"] or result["package_vm"])

    def test_manual_business_benchmark_is_explicit_and_not_pr_selection(self):
        result = scope.plan({}, "workflow_dispatch", "a" * 40, business_only=True)
        self.assertTrue(result["valid"] and result["business"])
        self.assertFalse(result["package"] or result["package_vm"] or result["legacy_vm"])
        self.assertIn("NOT validated", result["reasons"][0])
        with patch.object(scope, "complete_diff", side_effect=ValueError("unreadable PR")):
            result = scope.plan({}, "pull_request", "a" * 40, business_only=True)
        self.assertFalse(result["valid"])
        self.assertTrue(result["package_vm"] and result["legacy_vm"])

    def test_conflicting_manual_subsets_fail(self):
        self.assertFalse(scope.plan({}, "workflow_dispatch", "a" * 40, rollback_only=True, business_only=True)["valid"])


class BrowserScope(unittest.TestCase):
    pr = {"head": {"ref": "codex/fixture", "repo": {"id": 1}},
          "base": {"ref": "dev-architecture", "repo": {"id": 1}}}
    comparisons = [("common", "head"), ("base", "candidate")]
    customer = "src/pages/CustomerList.tsx"

    def test_each_registered_module_accepts_ordinary_edits(self):
        self.assertEqual(set(scope.BROWSER_FILES), {"customer", "risk", "plan", "library"})
        for name, paths in scope.BROWSER_FILES.items():
            rows = b"".join(b":100644 100644 aaaaaaa bbbbbbb M\t" + path.encode() + b"\n" for path in paths)
            with patch.object(scope, "git", return_value=rows):
                self.assertEqual(scope.browser_scope(self.pr, sorted(paths), self.comparisons), name)

    def test_mixed_unknown_shared_and_high_risk_changes_expand(self):
        for other in ["src/features/project/risk/RiskEditorFeedback.tsx", "src/components/customer/Other.tsx",
                      "src/components/customer/EditForms.tsx", "src/pages/CustomerDetail.tsx",
                      "src/features/project/library/batchUpload.ts", "api/routers/customer.ts", "db/schema.ts",
                      "src/App.tsx", "tests/e2e/customer-master.spec.ts", "docs/notes/simple.md"]:
            with self.subTest(other=other):
                self.assertEqual(scope.browser_scope(self.pr, [self.customer, other], self.comparisons), "full")
        self.assertEqual(scope.browser_scope(self.pr, [], self.comparisons), "full")

    def test_non_regular_or_non_modified_in_either_range_expands(self):
        def row(change):
            return (change + "\t" + self.customer + "\n").encode()
        edit = row(":100644 100644 aaaaaaa bbbbbbb M")
        for change in [":000000 100644 0000000 aaaaaaa A", ":100644 000000 aaaaaaa 0000000 D",
                       ":100644 100755 aaaaaaa aaaaaaa M", ":120000 120000 aaaaaaa bbbbbbb M",
                       ":100644 120000 aaaaaaa bbbbbbb T"]:
            for results in [(row(change), edit), (edit, row(change))]:
                with patch.object(scope, "git", side_effect=results):
                    self.assertEqual(scope.browser_scope(self.pr, [self.customer], self.comparisons), "full")

    def test_manual_and_invalid_plans_explicitly_default_to_full(self):
        for rollback in (True, False):
            for business in (True, False):
                self.assertEqual(scope.plan({}, "workflow_dispatch", "a" * 40, rollback, business)["browser_scope"], "full")
        with patch.object(scope, "complete_diff", side_effect=ValueError("bad candidate")):
            self.assertEqual(scope.plan({}, "pull_request", "a" * 40)["browser_scope"], "full")


class Results(unittest.TestCase):
    def needs(self, selected="true", result="success"):
        return {"scope": {"result": "success", "outputs": {"valid": "true", "business": selected}}, "business": {"result": result}}

    def test_required_success(self):
        gate.validate(self.needs(), {"business": "business"})

    def test_failed_cancelled_skipped_missing_required_jobs(self):
        for result in ["failure", "cancelled", "skipped", None]:
            with self.subTest(result=result), self.assertRaises(ValueError):
                gate.validate(self.needs(result=result), {"business": "business"})

    def test_missing_scope_or_outputs_cannot_pass(self):
        for needs in [{}, {"scope": {"result": "failure"}}, self.needs(selected=""), self.needs(selected="TRUE")]:
            with self.assertRaises(ValueError):
                gate.validate(needs, {"business": "business"})
        needs = self.needs()
        needs["scope"]["outputs"]["valid"] = "false"
        with self.assertRaises(ValueError):
            gate.validate(needs, {"business": "business"})

    def test_documentation_skip_is_explicit(self):
        self.assertIn("not validated", gate.validate(self.needs("false", "skipped"), {"business": "business"}))
        with self.assertRaises(ValueError):
            gate.validate(self.needs("false", "failure"), {"business": "business"})

    def test_called_package_is_required_by_the_combined_gate(self):
        needs = self.needs()
        needs["scope"]["outputs"]["package"] = "true"
        needs["package"] = {"result": "failure"}
        with self.assertRaises(ValueError):
            gate.validate(needs, {"business": "business", "package": "package"})


    def test_production_artifact_is_required_only_when_selected(self):
        for expected, results in [("true", ["failure", "cancelled", "skipped", None]),
                                  ("false", ["failure", "cancelled", "success", None])]:
            for result in results:
                needs = self.needs()
                needs["production-release"] = {"result": result}
                with self.subTest(expected=expected, result=result), self.assertRaises(ValueError):
                    gate.validate(needs, {"business": "business"}, expected)
        for expected, result in [("true", "success"), ("false", "skipped")]:
            needs = self.needs()
            needs["production-release"] = {"result": result}
            gate.validate(needs, {"business": "business"}, expected)
        for invalid in ["", "TRUE", True, False]:
            with self.assertRaises(ValueError):
                gate.validate(self.needs(), {"business": "business"}, invalid)

    def test_parallel_legacy_failure_cannot_be_hidden_by_business_success(self):
        needs = self.needs()
        needs["scope"]["outputs"].update(legacy_vm="true", package="true")
        needs["package"] = {"result": "success"}
        for result in ["failure", "cancelled", "skipped", None]:
            needs["deployment"] = {"result": result}
            with self.assertRaises(ValueError):
                gate.validate(needs, {"business": "business", "deployment": "legacy_vm", "package": "package"})


class LogTransport(unittest.TestCase):
    def test_reports_retained_byte_for_byte_and_console_is_small(self):
        data = b"normal log\nFDE_REPORT browser-results.json " + b"a" * 1400000 + b"\nlast\n"
        retained, console = io.BytesIO(), io.BytesIO()
        transport.stream(io.BytesIO(data), console, retained)
        self.assertEqual(data, retained.getvalue())
        self.assertLess(len(console.getvalue()), 500)

    def test_oversized_line_fails(self):
        with self.assertRaises(ValueError):
            transport.stream(io.BytesIO(b"a" * (3 * 1024 * 1024)), io.BytesIO(), io.BytesIO())

    def test_oversized_report_frame_fails(self):
        with self.assertRaises(ValueError):
            transport.stream(io.BytesIO(b"FDE_REPORT " + b"a" * (6 * 1024 * 1024)), io.BytesIO(), io.BytesIO())


class ReportGate(unittest.TestCase):
    def collect(self, content, lane="browser"):
        root = Path(tempfile.mkdtemp(prefix="fde-ci-report-fixture-"))
        if content is not None:
            (root / "fde-checks.log").write_bytes(content)
        env = dict(os.environ, RUNNER_TEMP=str(root), FDE_CI_LANE=lane, GITHUB_STEP_SUMMARY=str(root / "summary.md"))
        return subprocess.run([os.sys.executable, str(Path(__file__).with_name("collect-reports.py"))], env=env, capture_output=True).returncode

    def report(self, stats, marker=True):
        data = json.dumps({"stats": stats}).encode()
        return ((b"FDE_LANE_PASSED browser\n" if marker else b"") + b"FDE_REPORT browser-results.json " + base64.b64encode(data) + b"\n")

    def test_successful_browser_evidence(self):
        self.assertEqual(self.collect(self.report(dict(expected=3, unexpected=0, skipped=0, flaky=0))), 0)

    def test_per_report_limits_and_unknown_names(self):
        for name, lane, padding in [(b"browser-results.json", "browser", 4 * 1024 * 1024),
                                    (b"frontend-type-report.json", "quality", 2 * 1024 * 1024),
                                    (b"coverage-summary.json", "backend", 2 * 1024 * 1024),
                                    (b"unexpected.json", "browser", 1)]:
            payload = json.dumps({"stats": dict(expected=1, unexpected=0, skipped=0, flaky=0), "padding": "x" * padding}).encode()
            frame = f"FDE_LANE_PASSED {lane}\n".encode() + b"FDE_REPORT " + name + b" " + base64.b64encode(payload) + b"\n"
            with self.subTest(name=name):
                self.assertNotEqual(self.collect(frame, lane), 0)

    def test_browser_report_budget_and_other_report_limits(self):
        def frame(name, report):
            return b"FDE_REPORT " + name.encode() + b" " + base64.b64encode(json.dumps(report).encode()) + b"\n"
        stats = dict(expected=79, unexpected=0, skipped=0, flaky=0)
        marker = b"FDE_LANE_PASSED browser\n"
        self.assertEqual(self.collect(marker + frame("browser-results.json", {"stats": stats, "padding": "x" * 2800000})), 0)
        self.assertNotEqual(self.collect(marker + frame("browser-results.json", {"stats": stats, "padding": "x" * (4 * 1024 * 1024)})), 0)
        coverage = {"total": {"lines": {"pct": 70}, "branches": {"pct": 60}}, "padding": "x" * 2100000}
        self.assertNotEqual(self.collect(b"FDE_LANE_PASSED backend\n" + frame("coverage-summary.json", coverage), "backend"), 0)

    def test_zero_failed_skipped_flaky_and_missing_reports(self):
        for stats in [dict(expected=0, unexpected=0, skipped=0, flaky=0), dict(expected=3, unexpected=1, skipped=0, flaky=0),
                      dict(expected=3, unexpected=0, skipped=1, flaky=0), dict(expected=3, unexpected=0, skipped=0, flaky=1)]:
            self.assertNotEqual(self.collect(self.report(stats)), 0)
        for content in [None, b"", b"FDE_LANE_PASSED browser\n", self.report(dict(expected=3, unexpected=0, skipped=0, flaky=0), False)]:
            self.assertNotEqual(self.collect(content), 0)

    def test_combined_lane_requires_all_three_reports(self):
        reports = {
            "coverage-summary.json": {"total": {"lines": {"pct": 70}, "branches": {"pct": 60}}},
            "frontend-type-report.json": {"baselineCount": 0, "currentCount": 0, "newCount": 0},
            "browser-results.json": {"stats": dict(expected=3, unexpected=0, skipped=0, flaky=0)},
        }
        frames = [b"FDE_REPORT " + name.encode() + b" " + base64.b64encode(json.dumps(data).encode()) + b"\n" for name, data in reports.items()]
        marker = b"FDE_LANE_PASSED all\n"
        self.assertEqual(self.collect(marker + b"".join(frames), "all"), 0)
        self.assertNotEqual(self.collect(marker + b"".join(frames[:2]), "all"), 0)


class GitReplay(unittest.TestCase):
    # No app imports, databases, credentials or network. Intentionally retain the
    # tiny synthetic repository; project policy forbids scripted bulk deletion.
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp(prefix="fde-ci-scope-fixture-"))
        cls.previous = Path.cwd()
        os.chdir(cls.root)
        scope.git("init", "-b", "main")
        scope.git("config", "user.name", "CI fixture")
        scope.git("config", "user.email", "ci-fixture@example.invalid")

    @classmethod
    def tearDownClass(cls):
        os.chdir(cls.previous)

    def commit(self, name, content):
        target = self.root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        scope.git("add", "--", name)
        scope.git("commit", "-m", "fixture", "--", name)
        return scope.git("rev-parse", "HEAD").decode().strip()

    def test_browser_selection_checks_real_merge_candidate_and_event(self):
        path = BrowserScope.customer
        base = self.commit(path, "old list\n")
        scope.git("checkout", "-b", "codex/fixture")
        head = self.commit(path, "updated list\n")
        scope.git("checkout", "main")
        scope.git("merge", "--no-ff", "codex/fixture", "-m", "synthetic browser PR")
        candidate = scope.git("rev-parse", "HEAD").decode().strip()
        pr = {"base": dict(BrowserScope.pr["base"], sha=base), "head": dict(BrowserScope.pr["head"], sha=head)}
        result = scope.plan({"pull_request": pr}, "pull_request", candidate)
        self.assertTrue(result["valid"] and result["business"])
        self.assertEqual(result["browser_scope"], "customer")
        for side, change in [("head", {"ref": "main"}), ("head", {"ref": "release/test"}),
                             ("head", {"repo": {"id": 2}}), ("head", {"repo": None}),
                             ("base", {"ref": "main"}), ("base", {"ref": ""})]:
            changed = {**pr, side: {**pr[side], **change}}
            self.assertEqual(scope.plan({"pull_request": changed}, "pull_request", candidate)["browser_scope"], "full")
        self.assertEqual(scope.plan({"before": base}, "push", candidate)["browser_scope"], "full")

        # Same PR head, but the merge itself now adds another file, also on the
        # customer list. Even a single-module union cannot waive this addition.
        scope.git("checkout", "-b", "other-merge", base)
        scope.git("merge", "--no-ff", "--no-commit", "codex/fixture")
        extra = "src/components/customer/StakeholderCard.tsx"
        (self.root / extra).parent.mkdir(parents=True, exist_ok=True)
        (self.root / extra).write_text("new card\n", encoding="utf-8")
        scope.git("add", "--", extra)
        scope.git("commit", "-m", "merge-only addition")
        merged = scope.git("rev-parse", "HEAD").decode().strip()
        result = scope.plan({"pull_request": pr}, "pull_request", merged)
        self.assertTrue(result["valid"])
        self.assertIn(extra, result["paths"])
        self.assertEqual(result["browser_scope"], "full")
        scope.git("checkout", "main")

    def test_full_pr_not_last_commit_including_moved_base(self):
        base = self.commit("docs/notes/base.md", "baseline\n")
        scope.git("checkout", "-b", "feature")
        self.commit("db/schema.ts", "database change\n")
        head = self.commit("docs/notes/later.md", "last commit is only documentation\n")
        scope.git("checkout", "main")
        actual_base = self.commit("docs/notes/base-advanced.md", "target advanced\n")
        scope.git("merge", "--no-ff", "feature", "-m", "synthetic PR merge")
        candidate = scope.git("rev-parse", "HEAD").decode().strip()
        event = {"pull_request": {"head": {"sha": head}, "base": {"sha": base}}}
        result = scope.plan(event, "pull_request", candidate)
        self.assertTrue(result["valid"] and result["business"] and result["package"])
        self.assertEqual(result["base"], actual_base)
        self.assertIn("db/schema.ts", result["paths"])
        self.assertIn("docs/notes/later.md", result["paths"])
        event["pull_request"]["head"]["sha"] = base
        self.assertFalse(scope.plan(event, "pull_request", candidate)["valid"])
        self.assertFalse(scope.plan({"before": "f" * 40}, "push", candidate)["valid"])
        self.assertTrue(scope.plan({"before": actual_base}, "push", candidate)["package"])


    def test_legacy_change_in_earlier_commit_and_rename_stay_selected(self):
        base = self.commit("docs/notes/legacy-base.md", "baseline\n")
        scope.git("checkout", "-b", "legacy-feature")
        self.commit("deploy/https/Caddyfile", "synthetic legacy topology change\n")
        head = self.commit("docs/deployment/workspace-worker-stop.md", "Worker notes only\n")
        scope.git("checkout", "main")
        scope.git("merge", "--no-ff", "legacy-feature", "-m", "synthetic legacy PR")
        candidate = scope.git("rev-parse", "HEAD").decode().strip()
        event = {"pull_request": {"head": {"sha": head}, "base": {"sha": base}}}
        result = scope.plan(event, "pull_request", candidate)
        self.assertTrue(result["valid"] and result["legacy_vm"] and result["package"])
        self.assertIn("deploy/https/Caddyfile", result["paths"])
        self.assertIn("docs/deployment/workspace-worker-stop.md", result["paths"])



if __name__ == "__main__":
    unittest.main()
