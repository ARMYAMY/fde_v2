"""Copy only referenced screenshots from the stopped container's existing volume.

No bind mount, GitHub credential, arbitrary tar extraction or executable output.
The existing 128 MiB per-file container limit and 4 MiB JSON limit are unchanged.
"""
import hashlib
import re
import subprocess
import tarfile


def retain_screenshots(report, output, stream=None):
    expected = {}
    for image in report.get("fdeScreenshots", []):
        name = image["path"]
        if (not re.fullmatch(r"screenshots/shot-[0-9]{4,}\.(png|jpg)", name)
                or name in expected or type(image["bytes"]) is not int
                or not 0 < image["bytes"] <= 134217728
                or not re.fullmatch(r"[a-f0-9]{64}", image["sha256"])):
            raise ValueError("Invalid screenshot reference")
        expected[name] = image

    def check_attachments(value):
        if isinstance(value, dict):
            for attachment in value.get("attachments", []):
                if attachment.get("contentType") in ("image/png", "image/jpeg"):
                    if "body" in attachment or attachment.get("path") not in expected:
                        raise ValueError("Screenshot was not separated")
            for child in value.values():
                check_attachments(child)
        elif isinstance(value, list):
            for child in value:
                check_attachments(child)
    check_attachments(report)
    if not expected:
        return 0

    process = None
    if stream is None:
        process = subprocess.Popen(["docker", "cp", "fde-checks:/vm-fixture/browser-evidence/.", "-"],
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        stream = process.stdout
    retained = set()
    try:
        (output / "screenshots").mkdir(exist_ok=False)
        with tarfile.open(fileobj=stream, mode="r|") as archive:
            for member in archive:
                if member.isdir() and member.name in (".", "./"):
                    continue
                name = "screenshots/" + member.name.removeprefix("./")
                image = expected.get(name)
                if not member.isfile() or image is None or name in retained or member.size != image["bytes"]:
                    raise ValueError("Unexpected screenshot archive member")
                source = archive.extractfile(member)
                data = source.read(image["bytes"] + 1)
                signature = b"\x89PNG\r\n\x1a\n" if name.endswith(".png") else b"\xff\xd8\xff"
                if (len(data) != image["bytes"] or not data.startswith(signature)
                        or hashlib.sha256(data).hexdigest() != image["sha256"]):
                    raise ValueError("Screenshot bytes do not match result")
                with (output / name).open("xb") as target:
                    target.write(data)
                retained.add(name)
        if retained != set(expected):
            raise ValueError("Missing screenshot evidence")
        if process is not None:
            process.communicate(timeout=10)
            if process.returncode != 0:
                raise ValueError("Screenshot copy failed")
        return len(retained)
    finally:
        if process is not None:
            if process.poll() is None:
                process.kill()
            process.communicate(timeout=10)
