"""Authenticated persistence probe for a disposable systemd guest, entered via nsenter --net."""

import http.client
import json
import os
from pathlib import Path
import pwd
import re
import sys
import time
from urllib.parse import urlencode
from uuid import uuid4


class ProbeFailed(Exception):
    """Only these fixed diagnostics may be emitted; API errors may contain secrets."""


def require(condition, message):
    if not condition:
        raise ProbeFailed(message)


def request(method, path, payload=None, token=None):
    conn = http.client.HTTPConnection("127.0.0.1", 18080, timeout=5)
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        conn.request(method, path, body=payload, headers=headers)
        response = conn.getresponse()
        return response.status, response.read(2 * 1024 * 1024)
    finally:
        conn.close()


def wait_for_package(pid, release):
    proc = Path("/proc") / str(pid)
    namespace = proc / "ns/net"
    require(namespace.samefile("/proc/self/ns/net") and not namespace.samefile("/proc/1/ns/net"),
            "probe outside private service namespace")
    expected_uid = pwd.getpwnam("fde").pw_uid
    uid_line = next(line for line in (proc / "status").read_text().splitlines() if line.startswith("Uid:"))
    require(expected_uid > 0 and int(uid_line.split()[2]) == expected_uid, "unexpected service user")
    deadline = time.monotonic() + 90
    # The launcher verifies the release before exec'ing Node under the same PID.
    while time.monotonic() < deadline:
        if (proc / "exe").resolve(strict=True) == release / "runtime/node":
            argv = (proc / "cmdline").read_bytes().split(b"\0")
            if os.fsencode(release / "app/boot.js") in argv:
                try:
                    status, body = request("GET", "/")
                    if status == 200 and b"/assets/" in body:
                        return
                except (OSError, http.client.HTTPException):
                    pass
        time.sleep(0.5)
    raise ProbeFailed("packaged service readiness timed out")


def rpc(procedure, data, token=None, *, query=False):
    path = "/api/trpc/" + procedure
    wire = json.dumps({"json": data})
    if query:
        status, body = request("GET", path + "?" + urlencode({"input": wire}), token=token)
    else:
        status, body = request("POST", path, payload=wire, token=token)
    require(status == 200, f"{procedure} returned HTTP {status}")
    return json.loads(body)["result"]["data"]["json"]


def verify(phase, pid):
    os.umask(0o077)
    commit = os.environ["FDE_RELEASE_COMMIT"]
    require(re.fullmatch(r"[a-f0-9]{40}", commit), "invalid release commit")
    run_id = os.environ["GITHUB_RUN_ID"]
    attempt = os.environ["GITHUB_RUN_ATTEMPT"]
    require(re.fullmatch(r"[1-9][0-9]*", run_id) and re.fullmatch(r"[1-9][0-9]*", attempt),
            "invalid release run identity")
    release = Path("/data/fde/releases") / commit / f"{run_id}-{attempt}"
    wait_for_package(pid, release)
    username = os.environ["FDE_PROBE_USERNAME"]
    password = os.environ["FDE_PROBE_PASSWORD_NEW"]
    receipt = Path(os.environ["FDE_TEST_RECEIPT"])
    require(receipt.is_absolute(), "expected absolute receipt path")

    if phase == "create":
        initial = os.environ["FDE_PROBE_PASSWORD_INITIAL"]
        first = rpc("auth.login", {"username": username, "password": initial})
        require(first["user"]["passwordChangeOnly"] is True, "first login did not require password change")
        rpc("auth.changePassword", {"oldPassword": initial, "newPassword": password}, first["token"])

    session = rpc("auth.login", {"username": username, "password": password})
    user = session["user"]
    require(user["username"] == username and not user["passwordChangeOnly"], "unexpected login identity")
    token = session["token"]
    if phase == "create":
        name = "VM-persistence-" + uuid4().hex
        group = rpc("customerGroup.create", {"name": name}, token)
        require(group.get("existed") is False and group["id"] > 0, "expected a new synthetic customer")
        project = rpc("project.create", {
            "customerGroupId": group["id"], "ownerUserId": user["id"], "name": name, "businessType": "project",
        }, token)
        require(project["id"] > 0, "invalid project id")
        saved = {"projectId": project["id"], "projectName": name, "ownerId": user["id"]}
        with receipt.open("x") as stream:
            json.dump(saved, stream)
    else:
        saved = json.loads(receipt.read_text())

    require(user["id"] == saved["ownerId"], "expected original account")
    record = rpc("project.getOverview", {"projectId": saved["projectId"]}, token, query=True)["project"]
    require(record["id"] == saved["projectId"] and record["name"] == saved["projectName"],
            "project did not match original record")
    print(f"FDE_SYSTEMD_HTTP {phase} passed projectId={record['id']}")


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 3 and sys.argv[1] in {"create", "read"}, "invalid probe arguments")
        verify(sys.argv[1], int(sys.argv[2]))
    except Exception as error:
        message = str(error) if isinstance(error, ProbeFailed) else type(error).__name__
        sys.exit("FDE_SYSTEMD_HTTP_ERROR " + message)
