"""Real TLS, authentication and attachment probe. No response bodies in logs."""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import socket
import ssl
import sys
import time
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).parent))
from probe import ProbeFailed, require

HOST = "10.254.228.2"
CONTEXT = ssl.create_default_context(cafile=os.environ["FDE_TLS_CA"])
SPOOF = {"X-Forwarded-Proto": "http", "X-Forwarded-Host": "attacker.invalid",
         "X-Forwarded-For": "192.0.2.199", "X-Real-IP": "192.0.2.199",
         "Forwarded": "for=192.0.2.199;proto=http;host=attacker.invalid"}


def request(method, path, payload=None, token=None, extra=None):
    connection = http.client.HTTPSConnection(HOST, 443, context=CONTEXT, timeout=10)
    headers = {"Content-Type": "application/json", **SPOOF, **(extra or {})}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        connection.request(method, path, body=payload, headers=headers)
        response = connection.getresponse()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read(2 * 1024 * 1024)
    finally:
        connection.close()


def rpc(procedure, data, token=None, *, query=False):
    path = "/api/trpc/" + procedure
    wire = json.dumps({"json": data})
    if query:
        status, headers, body = request("GET", path + "?" + urlencode({"input": wire}), token=token)
    else:
        status, headers, body = request("POST", path, payload=wire, token=token)
    require(status == 200, procedure + "-http-" + str(status))
    return json.loads(body)["result"]["data"]["json"], headers


def wait_for_entry():
    # MainPID/executable visibility precedes Node's HTTP listener. Poll only
    # the idempotent public GET; never retry login, uploads or mutations.
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            status, headers, body = request("GET", "/")
            if status == 200 and b"/assets/" in body:
                require("text/html" in headers.get("content-type", ""), "entry-page-content-type")
                asset = re.search(rb'(?:src|href)="(/assets/[^" ]+\.(?:js|css))"', body)
                require(asset is not None, "entry-asset-reference")
                path = asset[1].decode("ascii")
                status, headers, _ = request("GET", path)
                require(status == 200 and ("javascript" if path.endswith(".js") else "text/css") in
                        headers.get("content-type", ""), "entry-static-asset")
                return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.25)
    raise ProbeFailed("entry-readiness-timeout")


def verify(phase):
    require(phase in ("headers", "upload", "read"), "invalid-phase")
    if phase == "headers":
        status, _, body = request("GET", "/proxy-contract")
        require(status == 200, "header-contract-status")
        headers = json.loads(body)
        for name, expected in {"host": HOST, "x-forwarded-host": HOST, "x-forwarded-proto": "https",
                               "x-forwarded-for": "10.254.228.1", "x-real-ip": "10.254.228.1"}.items():
            require(headers.get(name) == expected, "header-contract-" + name)
        require("forwarded" not in headers and headers.get("connection", "") != "upgrade", "forwarded-not-cleared")
        require(request("GET", "/", extra={"Host": "attacker.invalid"})[0] == 421, "foreign-host-accepted")
        connection = http.client.HTTPSConnection(HOST, 443, context=CONTEXT, timeout=10)
        try:
            # Headers only: reject too-large declared content before reading a body.
            connection.request("POST", "/api/project-files/upload", headers={"Content-Length": str(51 * 1024 * 1024)})
            require(connection.getresponse().status == 413, "body-limit-not-enforced")
        finally:
            connection.close()
        for port in (80, 18080):
            with socket.socket() as connection:
                connection.settimeout(2)
                require(connection.connect_ex((HOST, port)) != 0, "unexpected-direct-listener")
        print("FDE_ENTRY_PROXY headers-host-limit-loopback passed")
        return

    wait_for_entry()
    session, headers = rpc("auth.login", {"username": os.environ["FDE_PROBE_USERNAME"],
                                          "password": os.environ["FDE_PROBE_PASSWORD_NEW"]})
    require(not session["user"]["passwordChangeOnly"], "unexpected-password-state")
    cookie = headers.get("set-cookie", "")
    require("Secure" in cookie and "HttpOnly" in cookie and "SameSite=Lax" in cookie, "insecure-session-cookie")
    token = session["token"]
    # Exercise browser cookie authentication, rather than just bearer acceptance.
    status, _, body = request("GET", "/api/trpc/auth.me?" + urlencode({"input": json.dumps({"json": None})}),
                              extra={"Cookie": cookie.split(";", 1)[0]})
    require(status == 200 and json.loads(body)["result"]["data"]["json"]["user"]["id"] == session["user"]["id"],
            "cookie-authentication-failed")
    receipt = Path(os.environ["FDE_TEST_RECEIPT"])
    saved = json.loads(receipt.read_text())
    overview, _ = rpc("project.getOverview", {"projectId": saved["projectId"]}, token, query=True)
    require(overview["project"]["name"] == saved["projectName"], "project-not-preserved")
    # A tiny valid PNG, actual production upload/download endpoints.
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6ioAAAAASUVORK5CYII=")
    if phase == "upload":
        boundary = "fde-synthetic-boundary"
        fields = {"projectId": saved["projectId"], "expectedProjectVersion": overview["project"]["version"],
                  "title": "TLS synthetic attachment", "occurredAt": "2026-01-01T00:00:00Z"}
        chunks = []
        for name, value in fields.items():
            chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        chunks.extend([f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="synthetic.png"\r\nContent-Type: image/png\r\n\r\n'.encode(),
                       png, f"\r\n--{boundary}--\r\n".encode()])
        payload = b"".join(chunks)
        require(request("POST", "/api/project-files/upload", payload,
                        extra={"Content-Type": "multipart/form-data; boundary=" + boundary})[0] == 401,
                "anonymous-upload-accepted")
        status, _, body = request("POST", "/api/project-files/upload", payload, token,
                                  {"Content-Type": "multipart/form-data; boundary=" + boundary})
        require(status == 201, "authenticated-upload-http-" + str(status))
        saved["attachmentId"] = json.loads(body)["item"]["id"]
        receipt.write_text(json.dumps(saved))
    path = "/api/project-files/" + str(saved["attachmentId"]) + "/download"
    require(request("GET", path)[0] == 401, "anonymous-download-accepted")
    status, _, downloaded = request("GET", path, token=token)
    require(status == 200 and hashlib.sha256(downloaded).digest() == hashlib.sha256(png).digest(),
            "attachment-not-preserved")
    print("FDE_ENTRY_BUSINESS " + phase + " passed")


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 2, "invalid-arguments")
        verify(sys.argv[1])
    except Exception as error:
        sys.exit("FDE_ENTRY_ERROR " + (str(error) if isinstance(error, ProbeFailed) else type(error).__name__))
