"""Validate bounded allowlisted report frames after the isolated container stops."""
import base64
import json
import os
import pathlib

output = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-test-reports"
output.mkdir(exist_ok=False)
log = pathlib.Path(os.environ["RUNNER_TEMP"]) / "fde-checks.log"
if log.exists():
    retained = set()
    all_passed = False
    with log.open("rb") as source:
        while True:
            line = source.readline(3 * 1024 * 1024)
            if not line:
                break
            if len(line) >= 3 * 1024 * 1024:
                raise ValueError("Oversized report/log line")
            if not line.startswith(b"FDE_REPORT "):
                if line.startswith(b"All configured checks passed;"):
                    all_passed = True
                continue
            prefix, name, encoded = line.strip().split(b" ", 2)
            if name not in (b"coverage-summary.json", b"browser-results.json", b"frontend-type-report.json", b"project-parity-review.json"):
                raise ValueError("Unexpected report name")
            data = base64.b64decode(encoded, validate=True)
            if len(data) > 2 * 1024 * 1024 or not isinstance(json.loads(data), dict):
                raise ValueError("Invalid report")
            with (output / name.decode("ascii")).open("xb") as target:
                target.write(data)
            retained.add(name)
            print(f"Retained synthetic test report: {name.decode('ascii')}")
    if all_passed and retained != {b"coverage-summary.json", b"browser-results.json", b"frontend-type-report.json", b"project-parity-review.json"}:
        raise ValueError("Passing run is missing required reports")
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
    if browser_file.exists():
        stats = json.loads(browser_file.read_text())["stats"]
        summary += ["", f"浏览器：通过 **{stats['expected']}**，失败 **{stats['unexpected']}**，跳过 **{stats['skipped']}**，重试后通过 **{stats['flaky']}**。"]
    type_file = output / "frontend-type-report.json"
    if type_file.exists():
        types = json.loads(type_file.read_text())
        summary += ["", f"前端类型：历史基线 **{types['baselineCount']}**，当前 **{types['currentCount']}**，新增 **{types['newCount']}**。历史问题未宣称已清零。"]
    parity_file = output / "project-parity-review.json"
    if parity_file.exists():
        parity = json.loads(parity_file.read_text())
        summary += ["", f"项目逐页截图：**{len(parity.get('captures', []))}**张，仅合成环境和既有原型，用于人工对照，不是自动像素一致性证明。"]
    summary += ["", "附件为覆盖率、浏览器、前端类型及项目截图JSON报告，保留7天。生产服务未访问或改动。"]
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as target:
        target.write("\n".join(summary) + "\n")
