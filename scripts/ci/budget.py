"""Read-only monthly budget report. Billing actuals and job estimates stay separate."""
import argparse
import calendar
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone, timedelta
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError("Invalid nonnegative usage quantity")
    return value


def billing_actuals(payload, month):
    items = payload.get("usageItems")
    if not isinstance(items, list):
        raise ValueError("Billing usageItems missing")
    linux = 0
    net_usd = 0
    unknown = []
    for item in items:
        if str(item.get("product", "")).lower() != "actions":
            continue
        if item.get("date") and not str(item["date"]).startswith(month):
            raise ValueError("Billing returned a different month")
        # Includes storage/cache charges; a zero paid budget applies to all Actions SKUs.
        net_usd += number(item["netAmount"])
        sku = re.sub(r"[ _-]+", "_", str(item.get("sku", "")).lower())
        if sku in ("actions_linux",) and str(item.get("unitType", "")).lower() == "minutes":
            linux += number(item["grossQuantity"] if "grossQuantity" in item else item["quantity"])
        elif str(item.get("unitType", "")).lower() == "minutes":
            unknown.append(str(item.get("sku")))
    return {"standardLinuxMinutes": linux, "actionsNetUsd": round(net_usd, 6),
            "otherComputeSkus": sorted(set(unknown)), "scope": "billing account, all repositories"}


def job_estimates(records, month):
    total = 0
    per_run = defaultdict(int)
    unknown = []
    seen = set()
    for record in records:
        run, attempt, job = record["run"], record["attempt"], record["job"]
        key = (run["id"], attempt, job["id"])
        if key in seen:
            continue
        seen.add(key)
        # A skipped or billing-blocked job with no Set up job never executed.
        if not job.get("steps") or job.get("conclusion") == "skipped":
            continue
        if not job.get("started_at") or not job.get("completed_at"):
            unknown.append({"jobId": job["id"], "reason": "Job is running or timestamps missing"})
            continue
        start = datetime.fromisoformat(job["started_at"].replace("Z", "+00:00"))
        end = datetime.fromisoformat(job["completed_at"].replace("Z", "+00:00"))
        if start.strftime("%Y-%m") != month:
            continue
        if end < start:
            raise ValueError("Job ended before it started")
        if end.strftime("%Y-%m") != month:
            unknown.append({"jobId": job["id"], "reason": "Job crosses month boundary"})
        labels = set(job.get("labels", []))
        if "self-hosted" in labels or not labels.intersection({"ubuntu-24.04", "ubuntu-22.04", "ubuntu-latest"}):
            unknown.append({"jobId": job["id"], "reason": "Runner billing class not proven standard Linux"})
            continue
        # Round EACH job in EACH attempt, never the workflow's elapsed wall time.
        minutes = math.ceil((end - start).total_seconds() / 60)
        total += minutes
        per_run[(run["id"], attempt, run["event"])] += minutes
    return {"estimatedStandardLinuxJobMinutes": total,
            "runAttempts": [{"runId": k[0], "attempt": k[1], "event": k[2], "estimatedJobMinutes": v}
                            for k, v in sorted(per_run.items())], "unpricedJobs": unknown}


def evaluate(actual, estimate, policy, pr_runs, elapsed_days, days):
    alerts = []
    used = actual["standardLinuxMinutes"] if actual is not None else None
    if actual is None:
        alerts.append("BILLING_UNKNOWN: actual account usage unavailable; remaining quota is unknown")
    else:
        if actual["actionsNetUsd"] > policy["paidOverageUsd"]:
            alerts.append("PAID_USAGE: Actions net charges exceed the $0 policy")
        if actual["otherComputeSkus"]:
            alerts.append("OTHER_COMPUTE: other SKUs consume account allowance; Linux-only remaining value is not complete")
        if used >= policy["internalTargetMinutes"]:
            alerts.append("STOP_NEW_ROUTINE_RUNS: internal monthly target reached; required validation remains pending")
        elif used >= policy["criticalMinutes"]:
            alerts.append("CRITICAL: reserve remaining quota for required high-risk and merge validation")
        elif used >= policy["warningMinutes"]:
            alerts.append("WARNING: reduce routine full-run frequency")
        if used / max(1, elapsed_days) * days > policy["internalTargetMinutes"]:
            alerts.append("PROJECTED_OVER_TARGET: linear monthly projection exceeds internal target")
    if pr_runs >= policy["routineFullCandidateRunLimit"]:
        # This is deliberately conservative: PR event runs include light/blocked runs.
        alerts.append("PR_TRIGGER_REVIEW: monthly PR event run count reached the routine full-run planning limit")
    if estimate["estimatedStandardLinuxJobMinutes"] >= policy["internalTargetMinutes"]:
        alerts.append("REPOSITORY_ESTIMATE_OVER_TARGET: review triggers; estimate is not a bill")
    return {"alerts": alerts, "billingRemainingToInternalTarget": None if used is None else max(0, policy["internalTargetMinutes"] - used),
            "billingLinearProjectionMinutes": None if used is None else round(used / max(1, elapsed_days) * days, 2)}


class GitHub:
    def __init__(self, cache_dir=None):
        self.cache_dir = cache_dir
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        if not token:
            result = subprocess.run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\n\n",
                                    text=True, capture_output=True, check=True, timeout=20,
                                    env=dict(os.environ, GIT_TERMINAL_PROMPT="0"))
            token = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line).get("password")
        if not token:
            raise ValueError("No existing read credential")
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2026-03-10", "User-Agent": "fde-ci-budget-readonly"}

    def get(self, route):
        cached = None
        if self.cache_dir and "/attempts/" in route and "/jobs?" in route:
            cached = self.cache_dir / (hashlib.sha256(route.encode()).hexdigest() + ".json")
            if cached.exists():
                return json.loads(cached.read_text(encoding="utf-8"))
        request = urllib.request.Request("https://api.github.com/" + route, headers=self.headers)
        for attempt in range(2):
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    data = json.load(response)
                if cached and data.get("jobs") and all(job.get("status") == "completed" for job in data["jobs"]):
                    cached.parent.mkdir(parents=True, exist_ok=True)
                    cached.write_text(json.dumps(data), encoding="utf-8")
                return data
            except urllib.error.HTTPError as error:
                if attempt or error.code not in (502, 503, 504):
                    raise
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError):
                if attempt:
                    raise

    def pages(self, route, key):
        result = []
        for page in range(1, 101):
            data = self.get(route + ("&" if "?" in route else "?") + f"per_page=100&page={page}")
            if "/actions/runs?" in route and data.get("total_count", 0) > 1000:
                raise ValueError("Filtered Actions API exceeds 1000 runs; split the reporting window before counting")
            batch = data[key]
            if not isinstance(batch, list):
                raise ValueError("Invalid paginated response")
            result.extend(batch)
            if len(batch) < 100:
                return result
        raise ValueError("Pagination limit reached; refusing a truncated report")


def collect(client, repository, month):
    owner = repository.split("/")[0]
    year, month_number = map(int, month.split("-"))
    actual, errors = None, []
    for endpoint in ("usage/summary", "usage"):
        try:
            payload = client.get(f"users/{owner}/settings/billing/{endpoint}?year={year}&month={month_number}")
            actual = billing_actuals(payload, month)
            break
        except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ValueError, KeyError) as error:
            errors.append(f"{endpoint}: HTTP {error.code}" if isinstance(error, urllib.error.HTTPError) else f"{endpoint}: {type(error).__name__}")
    runs = client.pages(f"repos/{repository}/actions/runs?created={month}-01..{month}-{calendar.monthrange(year, month_number)[1]}", "workflow_runs")
    records = []
    print(f"Read {len(runs)} monthly workflow runs; collecting every attempt's jobs", file=sys.stderr, flush=True)
    def read_attempts(run):
        collected, failures = [], []
        for attempt in range(1, run["run_attempt"] + 1):
            try:
                jobs = client.pages(f"repos/{repository}/actions/runs/{run['id']}/attempts/{attempt}/jobs", "jobs")
                collected.extend({"run": {"id": run["id"], "event": run["event"]}, "attempt": attempt, "job": job} for job in jobs)
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ValueError, KeyError) as error:
                failures.append(f"JOBS_INCOMPLETE run={run['id']} attempt={attempt}: {type(error).__name__}")
        return collected, failures
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(read_attempts, run) for run in runs]
        for index, future in enumerate(as_completed(futures), 1):
            collected, failures = future.result()
            records.extend(collected)
            errors.extend(failures)
            if index % 10 == 0:
                print(f"Collected {index}/{len(runs)} runs", file=sys.stderr, flush=True)
    return actual, errors, runs, records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", default="ARMYAMY/fde_v2")
    parser.add_argument("--month", default=datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m"))
    parser.add_argument("--output", type=Path, required=True, help="Local JSON path; reports may contain private account usage")
    parser.add_argument("--fixture", type=Path, help="Offline sanitized snapshot containing billingActuals, runs and records")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.repository):
        parser.error("Expected owner/repository")
    if not re.fullmatch(r"\d{4}-(?:0[1-9]|1[0-2])", args.month):
        parser.error("Expected YYYY-MM")
    policy = json.loads(Path(__file__).with_name("budget-policy.json").read_text())
    if args.fixture:
        data = json.loads(args.fixture.read_text(encoding="utf-8"))
        actual, errors, runs, records = data.get("billingActuals"), data.get("billingErrors", []), data["runs"], data["records"]
    else:
        actual, errors, runs, records = collect(GitHub(args.output.parent / (args.output.stem + "-responses")), args.repository, args.month)
    estimate = job_estimates(records, args.month)
    now = datetime.now(timezone.utc)
    year, month_number = map(int, args.month.split("-"))
    days = calendar.monthrange(year, month_number)[1]
    elapsed = now.day if now.strftime("%Y-%m") == args.month else days
    pr_runs = sum(run["event"] == "pull_request" for run in runs)
    report = {"month": args.month, "repository": args.repository, "generatedAt": now.isoformat(), "policy": policy,
              "dataOrigin": "offline fixture, not billing evidence" if args.fixture else "GitHub read-only APIs",
              "billingActuals": actual, "billingErrors": errors, "repositoryJobEstimate": estimate,
              "prEventRunCount": pr_runs, "totalRunCount": len(runs),
              "coverageLimits": ["Job estimates cover runs created this month and every returned attempt; older runs rerun this month may be absent",
                                 "Account allowance is shared with other repositories and eligible products; repository estimates cannot prove remaining quota",
                                 "No paid spending limits were read or changed; this report does not enforce GitHub billing settings"],
              **evaluate(actual, estimate, policy, pr_runs, elapsed, days)}
    if any(error.startswith("JOBS_INCOMPLETE") for error in errors):
        report["alerts"].append("JOB_COLLECTION_INCOMPLETE: repository estimate is partial, not a complete monthly total")
    if estimate["unpricedJobs"]:
        report["alerts"].append("UNPRICED_JOBS: repository estimate excludes jobs with unknown duration or runner class")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("month", "billingActuals", "prEventRunCount", "totalRunCount", "alerts")}, ensure_ascii=False, indent=2))
    print("Repository rounded Job-minute ESTIMATE:", estimate["estimatedStandardLinuxJobMinutes"])
    return 2 if report["alerts"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
