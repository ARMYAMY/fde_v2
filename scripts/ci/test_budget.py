import json
from pathlib import Path
import unittest
import urllib.parse

import budget


POLICY = json.loads(Path(__file__).with_name("budget-policy.json").read_text())


class Billing(unittest.TestCase):
    def item(self, **changes):
        return dict(product="Actions", sku="actions_linux", unitType="minutes", grossQuantity=1000,
                    netQuantity=0, netAmount=0, **changes)

    def test_gross_usage_includes_free_allowance(self):
        result = budget.billing_actuals({"usageItems": [self.item()]}, "2026-12")
        self.assertEqual(result["standardLinuxMinutes"], 1000)

    def test_legacy_shape_paid_storage_and_other_runners(self):
        result = budget.billing_actuals({"usageItems": [dict(product="Actions", sku="Actions Linux", unitType="minutes", quantity=22, netAmount=0),
                                                      dict(product="Actions", sku="Actions Storage", unitType="GB", quantity=2, netAmount=1),
                                                      dict(product="Actions", sku="actions_windows", unitType="minutes", quantity=3, netAmount=0)]}, "2026-12")
        self.assertEqual(result["standardLinuxMinutes"], 22)
        self.assertEqual(result["actionsNetUsd"], 1)
        self.assertEqual(result["otherComputeSkus"], ["actions_windows"])

    def test_invalid_or_other_month_is_not_zero(self):
        for data in [{}, {"usageItems": [dict(product="Actions", netAmount=0, date="2026-11-01")]},
                     {"usageItems": [dict(product="Actions", netAmount=-1)]}]:
            with self.assertRaises((ValueError, KeyError)):
                budget.billing_actuals(data, "2026-12")


class JobMinutes(unittest.TestCase):
    def record(self, job_id=1, attempt=1, start="2026-12-02T00:00:00Z", end="2026-12-02T00:00:01Z", **changes):
        job = dict(id=job_id, started_at=start, completed_at=end, conclusion="success", labels=["ubuntu-24.04"], steps=[{"name": "Set up job"}])
        job.update(changes)
        return dict(run={"id": 10, "event": "pull_request"}, attempt=attempt, job=job)

    def test_round_each_parallel_job_and_each_attempt(self):
        rows = [self.record(1), self.record(2), self.record(1, attempt=2), self.record(1)]
        result = budget.job_estimates(rows, "2026-12")
        self.assertEqual(result["estimatedStandardLinuxJobMinutes"], 3)
        self.assertEqual(len(result["runAttempts"]), 2)

    def test_cancelled_partial_execution_is_not_free(self):
        result = budget.job_estimates([self.record(end="2026-12-02T00:01:01Z", conclusion="cancelled")], "2026-12")
        self.assertEqual(result["estimatedStandardLinuxJobMinutes"], 2)

    def test_skipped_and_unstarted_billing_blocked_are_not_executed(self):
        result = budget.job_estimates([self.record(conclusion="skipped"), self.record(2, steps=[], conclusion="failure")], "2026-12")
        self.assertEqual(result["estimatedStandardLinuxJobMinutes"], 0)

    def test_missing_times_and_unknown_runner_are_reported(self):
        result = budget.job_estimates([self.record(completed_at=None), self.record(2, labels=["self-hosted", "ubuntu-24.04"])], "2026-12")
        self.assertEqual(len(result["unpricedJobs"]), 2)

    def test_negative_duration_rejected(self):
        with self.assertRaises(ValueError):
            budget.job_estimates([self.record(end="2026-12-01T23:59:59Z")], "2026-12")


class Alerts(unittest.TestCase):
    def evaluate(self, used=None, paid=0, runs=1):
        actual = None if used is None else dict(standardLinuxMinutes=used, actionsNetUsd=paid, otherComputeSkus=[])
        return budget.evaluate(actual, dict(estimatedStandardLinuxJobMinutes=10), POLICY, runs, 31, 31)

    def test_billing_404_is_unknown_not_zero(self):
        result = self.evaluate()
        self.assertIsNone(result["billingRemainingToInternalTarget"])
        self.assertTrue(result["alerts"][0].startswith("BILLING_UNKNOWN"))

    def test_warning_critical_target_and_paid(self):
        for used, prefix in [(1200, "WARNING"), (1440, "CRITICAL"), (1600, "STOP_NEW_ROUTINE_RUNS")]:
            self.assertTrue(any(a.startswith(prefix) for a in self.evaluate(used)["alerts"]))
        self.assertTrue(any(a.startswith("PAID_USAGE") for a in self.evaluate(1, paid=0.01)["alerts"]))

    def test_pr_count_and_projection_warn_independently(self):
        self.assertTrue(any(a.startswith("PR_TRIGGER_REVIEW") for a in self.evaluate(10, runs=40)["alerts"]))
        result = budget.evaluate(dict(standardLinuxMinutes=300, actionsNetUsd=0, otherComputeSkus=[]),
                                 dict(estimatedStandardLinuxJobMinutes=1), POLICY, 1, 3, 31)
        self.assertTrue(any(a.startswith("PROJECTED_OVER_TARGET") for a in result["alerts"]))

    def test_planned_full_and_doc_runs_fit_target(self):
        planned = (POLICY["routineFullCandidateRunLimit"] * POLICY["planningMinutesPerFullCandidate"]
                   + POLICY["documentationRunLimit"] * POLICY["planningMinutesPerDocumentationRun"]
                   + POLICY["reservedMinutesForHighRiskMergeAndRecovery"])
        self.assertLessEqual(planned, POLICY["internalTargetMinutes"])
        self.assertEqual(POLICY["paidOverageUsd"], 0)


class Pagination(unittest.TestCase):
    def test_all_pages_and_api_truncation(self):
        client = object.__new__(budget.GitHub)
        client.get = lambda route: {"jobs": list(range(100)) if urllib.parse.parse_qs(urllib.parse.urlsplit(route).query)["page"] == ["1"] else [100]}
        self.assertEqual(len(client.pages("repos/a/b/jobs", "jobs")), 101)
        client.get = lambda _: {"total_count": 1001, "workflow_runs": []}
        with self.assertRaises(ValueError):
            client.pages("repos/a/b/actions/runs?created=2026-12-01", "workflow_runs")


if __name__ == "__main__":
    unittest.main()
