"""Validate bounded allowlisted report frames after the isolated container stops."""
import base64
import json
import os
import pathlib
from browser_evidence import retain_screenshots

lane = os.environ["FDE_CI_LANE"]
required = {"all": {b"coverage-summary.json", b"browser-results.json", b"frontend-type-report.json"}, "backend": {b"coverage-summary.json"}, "browser": {b"browser-results.json"},
            "quality": {b"frontend-type-report.json"}}[lane]
output = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-test-reports"
output.mkdir(exist_ok=False)
log = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-checks.log"
if log.exists():
    retained = set()
    all_passed = False
    with log.open("rb") as source:
        while True:
            line = source.readline(6 * 1024 * 1024)
            if not line:
                break
            limit = (6 if line.startswith(b"FDE_REPORT ") else 3) * 1024 * 1024
            if len(line) >= limit:
                raise ValueError("Oversized report/log line")
            if not line.startswith(b"FDE_REPORT "):
                if line.strip() == f"FDE_LANE_PASSED {lane}".encode():
                    all_passed = True
                continue
            prefix, name, encoded = line.strip().split(b" ", 2)
            if name not in (b"coverage-summary.json", b"browser-results.json", b"frontend-type-report.json"):
                raise ValueError("Unexpected report name")
            data = base64.b64decode(encoded, validate=True)
            report_limit = 4 * 1024 * 1024 if name == b"browser-results.json" else 2 * 1024 * 1024
            if len(data) > report_limit or not isinstance(json.loads(data), dict):
                raise ValueError("Invalid report")
            with (output / name.decode("ascii")).open("xb") as target:
                target.write(data)
            retained.add(name)
            print(f"Retained synthetic test report: {name.decode('ascii')}")
    summary = ["## 远程质量检查", "", "测试、编译和浏览器均在GitHub临时环境执行。", ""]
    coverage_file = output / "coverage-summary.json"
    if coverage_file.exists():
        coverage = json.loads(coverage_file.read_text())
        total = coverage["total"]
        summary += [f"API与契约：行覆盖率 **{total['lines']['pct']}%**，分支覆盖率 **{total['branches']['pct']}%**。", "", "该统计不包含前端或浏览器执行过程；整体覆盖仍需提高。", "", "| 关键文件 | 行覆盖率 | 分支覆盖率 |", "| --- | --- | --- |"]
        policy = json.loads(pathlib.Path("tests/coverage-baseline.json").read_text())
        for name in policy["files"]:
            values = next((value for key, value in coverage.items() if key.endswith("/" + name)), None)
            if values:
                summary.append(f"| {name} | {values['lines']['pct']}% | {values['branches']['pct']}% |")
    browser_file = output / "browser-results.json"
    browser_failed = False
    if browser_file.exists():
        browser = json.loads(browser_file.read_text())
        stats = browser["stats"]
        count = retain_screenshots(browser, output)
        browser_failed = stats["expected"] <= 0 or any(stats[key] != 0 for key in ("unexpected", "skipped", "flaky"))
        shard = os.environ.get("FDE_BROWSER_SHARD")
        if shard:
            plan = browser.get("fdePlan", {})
            material = browser.get("fdeMaterialRun", {}).get("stats", {})
            material_count = material.get("expected", 0)
            if (shard not in ("1", "2") or lane != "browser" or plan.get("shard") != shard
                    or plan.get("scope") != os.environ["FDE_BROWSER_SCOPE"]
                    or not 0 < plan.get("assigned", 0) < plan.get("selected", 0)
                    or stats["expected"] != plan.get("assigned") + material_count
                    or (shard == "1" and (material_count <= 0 or any(
                        material.get(key) != 0 for key in ("unexpected", "skipped", "flaky"))))
                    or (shard == "2" and "fdeMaterialRun" in browser)):
                browser_failed = True
            summary += ["", f"范围 {plan.get('scope')}，第 {shard}/2 路，主套件 {plan.get('assigned')}/{plan.get('selected')} 项，材料 {material_count} 项。"]
        summary += ["", f"浏览器：通过 **{stats['expected']}**，失败 **{stats['unexpected']}**，跳过 **{stats['skipped']}**，重试后通过 **{stats['flaky']}**。"]
        summary += ["", f"截图：**{count}** 张，独立附件保存；JSON仅含结果和图片路径。"]
    type_file = output / "frontend-type-report.json"
    if type_file.exists():
        types = json.loads(type_file.read_text())
        summary += ["", f"前端类型：历史基线 **{types['baselineCount']}**，当前 **{types['currentCount']}**，新增 **{types['newCount']}**。历史问题未宣称已清零。"]
    summary += ["", "附件为覆盖率、浏览器及前端类型JSON报告，保留1天。生产服务未访问或改动。"]
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as target:
        target.write("\n".join(summary) + "\n")
    if not all_passed or retained != required:
        raise ValueError("Missing lane completion marker or required reports")
    if browser_failed:
        raise ValueError("Incomplete browser plan or zero, failed, skipped or flaky tests")
else:
    raise ValueError("Required container log is missing")
