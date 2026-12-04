"""Separate an exact CI candidate from standalone reviewed integration packaging."""
import json
import os
import re
import subprocess
import sys


def validate_vm_workflow(workflow, candidate_validation):
    if workflow == "Isolated integration runtime package":
        return
    if workflow == "Isolated test foundation" and candidate_validation is True:
        return
    raise ValueError("VM rehearsal requires the standalone workflow or an exact validated CI caller")


def validate_source(event, commit, requested, candidate, candidate_validation, is_ancestor):
    exact = lambda value: bool(re.fullmatch(r"[a-f0-9]{40}", value or ""))
    if not exact(commit) or not isinstance(candidate_validation, bool):
        raise ValueError("Invalid source identity")
    if candidate_validation:
        if not exact(candidate) or requested != candidate or commit != candidate:
            raise ValueError("Called CI package must match the exact workflow candidate")
    elif event == "workflow_dispatch":
        if not exact(requested) or requested != commit:
            raise ValueError("Standalone package requires an exact requested SHA")
        if not is_ancestor(commit):
            raise ValueError("Standalone package source must be reachable from dev-architecture")
    elif not exact(candidate) or commit != candidate:
        raise ValueError("Candidate SHA mismatch")


def main():
    if sys.argv[1:] == ["--check-vm-workflow"]:
        validate_vm_workflow(os.environ.get("GITHUB_WORKFLOW", ""), os.environ.get("FDE_CANDIDATE_VALIDATION") == "true")
        return
    if sys.argv[1:]:
        raise ValueError("Unknown source policy command")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], text=True).strip()
    flag = os.environ.get("FDE_CANDIDATE_VALIDATION", "false")
    if flag not in ("true", "false"):
        raise ValueError("Invalid candidate validation mode")
    validate_source(os.environ["GITHUB_EVENT_NAME"], commit, os.environ.get("REQUESTED_SHA", ""),
                    os.environ["GITHUB_SHA"], flag == "true",
                    lambda sha: subprocess.run(["git", "merge-base", "--is-ancestor", sha, "origin/dev-architecture"], check=False).returncode == 0)
    context = {"commit": commit, "sourceTree": tree, "event": os.environ["GITHUB_EVENT_NAME"],
               "candidateValidation": flag == "true", "head": os.environ.get("PR_HEAD", ""),
               "base": os.environ.get("PR_BASE", ""), "runId": os.environ["GITHUB_RUN_ID"], "attempt": os.environ["GITHUB_RUN_ATTEMPT"]}
    print("FDE_INTEGRATION_CONTEXT " + json.dumps(context, sort_keys=True))
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as output:
        output.write("FDE_RELEASE_COMMIT=" + commit + "\nFDE_SOURCE_TREE=" + tree + "\nFDE_CANDIDATE_VALIDATION=" + flag + "\n")


if __name__ == "__main__":
    main()
