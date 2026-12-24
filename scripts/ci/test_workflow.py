import json
import re
from pathlib import Path
import unittest


class DeploymentWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(__file__).resolve().parents[2]
        text = (cls.root / ".github/workflows/test-foundation.yml").read_text()
        cls.jobs = {m.group(1): m.group(2) for m in re.finditer(
            r"^  ([a-z][a-z-]*):\n(.*?)(?=^  [a-z][a-z-]*:|\Z)", text, re.M | re.S)}

    def test_public_two_browser_lanes_private_full_and_unique_artifacts(self):
        job = self.jobs["business"]
        matrix = next(line for line in job.splitlines() if "include: ${{ fromJSON(" in line)
        self.assertIn("github.event.repository.private == false && github.event.repository.visibility == 'public'", matrix)
        public, private = [json.loads(value) for value in re.findall(r"'(\[.*?\])'", matrix)]
        self.assertEqual(public, [{"lane": "backend"}, {"lane": "quality"},
                                  {"lane": "browser", "shard": "1"}, {"lane": "browser", "shard": "2"}])
        self.assertEqual(private, [{"lane": "all"}])
        self.assertIn("fail-fast: false", job)
        self.assertNotIn("continue-on-error", job)
        self.assertIn("needs.scope.outputs.browser_scope", job)
        for prefix in ("business-", "isolated-test-reports-", "isolated-browser-screenshots-"):
            self.assertIn("name: " + prefix + "${{ matrix.lane }}${{ matrix.shard }}", job)
        for name in ("FDE_BROWSER_SCOPE", "FDE_BROWSER_SHARD"):
            self.assertIn(name + ":", job)
            self.assertIn("--env " + name, (self.root / "scripts/ci/run-isolated.sh").read_text())
            self.assertIn(name + "=", (self.root / "scripts/ci/container-entry.sh").read_text())

    def test_legacy_vm_is_independent_but_still_executes_real_cutover_and_boots(self):
        job = self.jobs["deployment"]
        self.assertIn("needs: scope\n", job)
        self.assertNotIn("needs.business", job)
        self.assertNotIn("needs.package", job)
        for command in ["bash scripts/ci/run-isolated.sh", "bash scripts/ci/https-systemd-vm.sh"]:
            self.assertIn(command, job)
        self.assertNotIn("production-release-${{", job)

    def test_production_cannot_start_before_all_checks_or_on_nonmain_subset(self):
        job = self.jobs["production-release"]
        self.assertIn("needs: [scope, business, deployment, package]", job)
        condition = job.split("    runs-on:")[0]
        for expected in ["github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/main'",
                         "!inputs.rollback_only", "!inputs.business_only", "needs.scope.outputs.valid == 'true'",
                         "needs.business.result == 'success'", "needs.deployment.result == 'success'",
                         "needs.package.result == 'success'"]:
            self.assertIn(expected, condition)
        self.assertLess(job.index("python3 scripts/ci/check-results.py"), job.index("node scripts/ci/build-release.mjs"))
        self.assertIn("production-release-${{ github.sha }}", job)

    def test_final_gate_waits_for_all_checks_and_artifact_result(self):
        job = self.jobs["foundation"]
        self.assertIn("needs: [scope, business, deployment, package, production-release]", job)
        self.assertIn("if: always()", job)
        self.assertIn("FDE_PRODUCTION_RELEASE_REQUIRED:", job)
        self.assertIn('"deployment":"legacy_vm"', job)
        self.assertIn("python3 scripts/ci/check-results.py", job)
