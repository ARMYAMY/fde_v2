"""Fixed final gate: skipped/cancelled/missing required work never means success."""
import json
import os


def validate_production_release(needs, required):
    if required not in ("true", "false"):
        raise ValueError("Missing/invalid production release requirement")
    result = needs.get("production-release", {}).get("result")
    expected = "success" if required == "true" else "skipped"
    if result != expected:
        raise ValueError(f"Production release: {result}; {expected} required")


def validate(needs, lanes, production_release=None):
    scope = needs.get("scope", {})
    outputs = scope.get("outputs", {})
    if scope.get("result") != "success" or outputs.get("valid") != "true":
        raise ValueError("Scope calculation failed or missing")
    selected = False
    for job, flag in lanes.items():
        value = outputs.get(flag)
        if value not in ("true", "false"):
            raise ValueError(f"Missing/invalid scope output: {flag}")
        result = needs.get(job, {}).get("result")
        if value == "true":
            selected = True
            if result != "success":
                raise ValueError(f"Required {job}: {result}; success required")
        elif result != "skipped":
            raise ValueError(f"Unexpected result for unselected {job}: {result}")
    if production_release is not None:
        validate_production_release(needs, production_release)
    return "Selected checks passed" if selected else "Documentation checks only; business/deployment not validated"


if __name__ == "__main__":
    needs = json.loads(os.environ["FDE_NEEDS"])
    lanes = json.loads(os.environ["FDE_LANES"])
    print(json.dumps(needs, indent=2))
    message = validate(needs, lanes, os.environ.get("FDE_PRODUCTION_RELEASE_REQUIRED"))
    print(message)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
        output.write("## CI 最终检查\n\n" + message + "\n\n```json\n" + json.dumps(needs, indent=2) + "\n```\n")
