"""Select conservative CI lanes from the complete Git PR diff, never an API page."""
import json
import os
import posixpath
import re
import subprocess
from pathlib import Path


def git(*args):
    return subprocess.check_output(["git", *args], timeout=60)


def sha(value):
    if not re.fullmatch(r"[a-f0-9]{40}", value or ""):
        raise ValueError("Expected an exact Git SHA")
    return value


def parse_changes(raw):
    fields = raw.decode("utf-8", errors="strict").split("\0")
    if fields.pop() != "":
        raise ValueError("Truncated NUL diff")
    paths = set()
    while fields:
        status = fields.pop(0)
        if not re.fullmatch(r"[AMDTUXB]|[RC][0-9]{1,3}", status):
            raise ValueError("Unknown change status")
        for _ in range(2 if status[0] in "RC" else 1):
            if not fields:
                raise ValueError("Truncated rename/copy")
            name = fields.pop(0)
            if not name or name.startswith("/") or "\\" in name or any(p in (".", "..", "") for p in name.split("/")) or any(ord(c) < 32 for c in name):
                raise ValueError("Unsafe Git path")
            paths.add(name)
    return sorted(paths)


def complete_diff(event, event_name, candidate):
    sha(candidate)
    if git("rev-parse", "HEAD").decode().strip() != candidate:
        raise ValueError("Checkout does not match candidate")
    if event_name == "pull_request":
        head = sha(event["pull_request"]["head"]["sha"])
        recorded_base = sha(event["pull_request"]["base"]["sha"])
        parents = git("show", "-s", "--format=%P", candidate).decode().split()
        if len(parents) != 2 or parents[1] != head:
            raise ValueError("Expected the exact PR merge candidate")
        base = parents[0]
        # GitHub's event base may lag the actual refreshed merge candidate.
        git("merge-base", "--is-ancestor", recorded_base, base)
        common = git("merge-base", "--all", base, head).decode().split()
        if len(common) != 1:
            raise ValueError("Ambiguous PR merge base")
        raw = git("diff", "--name-status", "-z", "-M", common[0], head, "--")
        # Include any content introduced while forming the merge candidate too.
        extra = git("diff", "--name-status", "-z", "-M", base, candidate, "--")
        return sorted(set(parse_changes(raw) + parse_changes(extra))), common[0], base, head
    if event_name == "push":
        base = sha(event.get("before"))
        if base == "0" * 40:
            raise ValueError("New branch has no comparison base")
        git("merge-base", "--is-ancestor", base, candidate)
        return parse_changes(git("diff", "--name-status", "-z", "-M", base, candidate, "--")), base, base, candidate
    raise ValueError("Unsupported automatic event")


# Opt in individual UI files, never a whole directory. In particular, customer
# access, shared project state, uploads and the browser tests themselves stay full.
BROWSER_FILES = {
    "customer": {
        "src/pages/CustomerList.tsx",
        "src/components/customer/CustomerMasterDialog.tsx",
        "src/components/customer/MethodologyEditForm.tsx",
        "src/components/customer/ProfileEditForm.tsx",
        "src/components/customer/StakeholderCard.tsx",
    },
    "risk": {
        "src/components/project/fusion/RiskFieldEditor.tsx",
        "src/features/project/risk/RiskEditorFeedback.tsx",
    },
    "plan": {
        "src/components/project/fusion/PlanCalendar.tsx",
        "src/components/project/fusion/PlanGrabPan.ts",
        "src/components/project/fusion/PlanScroll.ts",
        "src/components/project/fusion/PlanToday.ts",
        "src/components/project/fusion/RequirementGantt.tsx",
        "src/features/project/requirements/taskDrag.ts",
        "tests/publicProjectPlanning.test.tsx",
    },
    "library": {
        "src/features/project/library/LibraryPdfPreview.tsx",
        "src/features/project/library/previewFormat.ts",
        "tests/libraryPreviewFormat.test.tsx",
    },
}


def browser_scope(pr, paths, comparisons):
    base, head = pr.get("base", {}), pr.get("head", {})
    repo = (base.get("repo") or {}).get("id")
    if (base.get("ref") != "dev-architecture" or not (head.get("ref") or "").startswith("codex/")
            or not repo or (head.get("repo") or {}).get("id") != repo):
        return "full"
    selected = [name for name, files in BROWSER_FILES.items() if paths and files.issuperset(paths)]
    if len(selected) != 1:
        return "full"
    # Check both PR ranges. A name-only union hides additions, renames and
    # executable/symlink changes. With no rename detection, renames become D+A.
    for before, after in comparisons:
        rows = git("diff", "--raw", "--no-renames", before, after, "--").splitlines()
        if not rows or any(not re.fullmatch(rb":100644 100644 [0-9a-f]+ [0-9a-f]+ M\t[^\t]+", row) for row in rows):
            return "full"
    return selected[0]


def read_blob(ref, name):
    mode = git("--literal-pathspecs", "ls-tree", ref, "--", name).decode()
    if not mode:
        return None  # deleted or newly added at this side of the diff
    if not mode.startswith("100644 blob "):
        raise ValueError("Documentation must be a regular non-executable file")
    size = int(git("cat-file", "-s", f"{ref}:{name}"))
    if size > 512 * 1024:
        raise ValueError("Documentation exceeds inspection limit")
    return git("show", f"{ref}:{name}").decode("utf-8", errors="strict")


SENSITIVE_DOC = re.compile(
    r"deploy|security|permission|migration|test|ci[_/-]|workflow|architecture|dependency|"
    r"auth|identity|database|schema|contract|credential|token|access|role|"
    r"架构|权限|部署|测试|运维|安全|认证|鉴权|身份|数据库|契约|依赖", re.I)
COMMAND = re.compile(r"```|~~~|(?:^|\s)(?:sudo|docker|systemctl|npm|pnpm|npx|bash|powershell|curl|kubectl|sqlite3|chmod|chown)\s|<script\b", re.I | re.M)


def ordinary_doc(name, contents):
    return (name.endswith(".md") and (name.startswith("docs/") or name in ("CHANGELOG.md", "README.md"))
            and not SENSITIVE_DOC.search(name)
            and bool(contents) and all(not COMMAND.search(text) for text in contents))


# An explicit topology map, not a general Markdown exemption. These operational
# documents retain full business/package checks, including their command blocks.
# Unknown docs and references to legacy operations or shared CI retain all lanes.
DEPLOYMENT_DOC_LANES = {
    "docs/deployment/database-bootstrap.md": ("business", "package"),
    "docs/deployment/integration-release.md": ("business", "package"),
    "docs/deployment/integration-systemd.md": ("business", "package", "package_vm"),
    "docs/deployment/integration-entry-release.md": ("business", "package", "package_vm"),
    "docs/deployment/workspace-worker-stop.md": ("business", "package"),
}
# Environment identifiers have ASCII boundaries even in adjacent Chinese prose.
CROSS_TOPOLOGY_OPERATION = re.compile(
    r"deploy/https|fde-https|https-systemd-vm|systemd-guest|https_cutover|"
    r"18890|18990|8621c85|scripts/local-ops|[.]github/workflows|"
    r"scripts/ci/(?!integration-release/)|Caddyfile|tls-(?:internal|provided)[.]caddy|"
    r"(?a:\bFDE_(?:BOOT_ENTRY|BIND_HOST|GATEWAY_MODE|TLS_CONFIG|ADMIN_SOCKET|PUBLIC_IP|HTTPS_PORT|APP_PORT|CERT_CHAIN|CERT_KEY|CA_FILE)\b)|"
    r"\bcaddy\s+(?:run|reload|validate|adapt|stop|start)\b", re.I)


NEW_TOPOLOGY_OPERATION = re.compile(
    r"scripts/ci/integration-release/systemd-vm/|deploy/integration-(?:nginx|systemd)|fde-integration(?:-proxy)?[.]service|"
    r"\b(?:systemctl|mount|umount|mountpoint|findmnt|nginx)\s", re.I)


def deployment_doc_lanes(name, contents):
    from urllib.parse import unquote
    selected = DEPLOYMENT_DOC_LANES.get(name)
    if not selected or not contents or any(CROSS_TOPOLOGY_OPERATION.search(unquote(text)) for text in contents):
        return None
    # Even a known bootstrap/worker document can acquire service/mount commands.
    # Escalate its new topology checks instead of treating the path as a waiver.
    if any(NEW_TOPOLOGY_OPERATION.search(unquote(text)) for text in contents):
        return tuple(set(selected) | {"package_vm"})
    return selected


def classify(paths, reader):
    if not paths:
        return {"business": True, "legacy_vm": True, "package": True, "package_vm": True,
                "reasons": ["Empty change set: conservative full validation"]}
    flags = dict(business=False, legacy_vm=False, package=False, package_vm=False)
    reasons = []
    for name in paths:
        contents = reader(name)
        doc_lanes = deployment_doc_lanes(name, contents)
        if doc_lanes:
            for lane in doc_lanes:
                flags[lane] = True
            reasons.append(f"Operational document; full business and mapped topology checks: {name}")
            continue
        if ordinary_doc(name, contents):
            reasons.append(f"Ordinary documentation: {name}")
            continue
        flags["business"] = True  # only the browser suite can be narrowed
        if name in ("api/boot.ts", "api/lib/env.ts", "api/lib/vite.ts"):
            # The browser harness creates its own server instead of executing
            # production boot. Retain real startup/rejection and package checks.
            flags = dict.fromkeys(flags, True)
        elif name.startswith(("deploy/https/", "scripts/local-ops/")) or name in ("tests/https_cutover.py", "tests/systemd-guest.py", "scripts/ci/build-release.mjs", "scripts/ci/https-systemd-vm.sh"):
            flags["legacy_vm"] = True
        elif name.startswith(("deploy/integration-systemd/", "deploy/integration-nginx/", "scripts/ci/integration-release/systemd-vm/")):
            flags["package"] = flags["package_vm"] = True
        elif name.startswith(("db/", "scripts/ci/integration-release/")):
            flags["package"] = True
        elif name.startswith(("api/", "src/", "domain/", "contracts/", "tests/", "public/")) and not name.endswith(".md"):
            pass  # all original business checks, including permissions and DB recovery
        else:
            # CI/shared config/dependencies/operational docs/new paths are not proven safe.
            flags = dict.fromkeys(flags, True)
        reasons.append(f"Business checks; deployment lanes according to path: {name}")
    return {**flags, "reasons": reasons}


def check_doc_links(paths, ref):
    for name in paths:
        if not name.endswith(".md"):
            continue
        text = read_blob(ref, name)
        if text is None:
            continue
        # Validate changed documents' relative file targets without outbound requests.
        for target in re.findall(r"\]\(([^\s)]+)(?:\s+\"[^\"]*\")?\)", text):
            target = target.strip("<>").split("#", 1)[0]
            if not target or re.match(r"[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("/"):
                continue
            from urllib.parse import unquote
            resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), unquote(target)))
            if resolved.startswith("../"):
                raise ValueError(f"Documentation link escapes repository: {name}")
            git("cat-file", "-e", f"{ref}:{resolved}")


def plan(event, event_name, candidate, rollback_only=False, business_only=False):
    if event_name == "workflow_dispatch":
        if business_only and rollback_only:
            return dict(valid=False, business=True, browser_scope="full", legacy_vm=True, package=True, package_vm=True,
                        candidate=candidate, paths=[], reasons=["Conflicting manual scopes; final gate must fail"])
        if business_only:
            return dict(valid=True, business=True, browser_scope="full", legacy_vm=False, package=False, package_vm=False,
                        candidate=candidate, paths=[], reasons=["Manual complete-business benchmark only; package/VM/release NOT validated; not full CI acceptance"])
        return dict(valid=True, business=not rollback_only, browser_scope="full", legacy_vm=True, package=not rollback_only, package_vm=not rollback_only,
                    candidate=candidate, reasons=["Manual dispatch: full applicable validation"], paths=[])
    try:
        paths, common, base, head = complete_diff(event, event_name, candidate)
        def reader(name):
            if not name.endswith(".md"):
                return []
            return [text for ref in (common, candidate) if (text := read_blob(ref, name)) is not None]
        result = classify(paths, reader)
        git("diff", "--check", common, head, "--")
        git("diff", "--check", base, candidate, "--")
        check_doc_links(paths, candidate)
        selected = "full"
        if event_name == "pull_request":
            selected = browser_scope(event["pull_request"], paths, [(common, head), (base, candidate)])
        return dict(result, valid=True, browser_scope=selected, candidate=candidate, base=base, head=head, merge_base=common, paths=paths)
    except (ValueError, KeyError, UnicodeError, subprocess.SubprocessError) as error:
        # Select all expensive lanes AND keep the final gate red. No silent green fallback.
        return dict(valid=False, business=True, browser_scope="full", legacy_vm=True, package=True, package_vm=True,
                    candidate=candidate, paths=[], reasons=[f"Scope failed: {type(error).__name__}; full fallback; final gate must fail"])


if __name__ == "__main__":
    result = plan(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8")),
                  os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_SHA"], os.environ.get("FDE_ROLLBACK_ONLY") == "true",
                  os.environ.get("FDE_BUSINESS_ONLY") == "true")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    Path("ci-scope.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        for name in ("valid", "business", "legacy_vm", "package", "package_vm", "browser_scope"):
            output.write(f"{name}={str(result[name]).lower()}\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        summary.write("## CI 范围判断\n\n```json\n" + json.dumps(result, ensure_ascii=False, indent=2) + "\n```\n")
