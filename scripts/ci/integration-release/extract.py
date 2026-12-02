"""Extract only our bounded, digest-verified package into a new directory.

Run on the disposable hosted runner, not on a real deployment server.
"""
import hashlib
import json
import os
import pathlib
import posixpath
import sys
import tarfile

if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("Hosted CI only")
output = pathlib.Path(sys.argv[1]).resolve()
target = pathlib.Path(sys.argv[2]).absolute()
checks = json.loads((output / "release-checksums.json").read_text())
name = checks["archive"]
if pathlib.PurePosixPath(name).name != name or not name.endswith(".tar.gz"):
    raise SystemExit("Invalid archive name")
archive = output / name
if archive.stat().st_size > 1024 * 1024 * 1024:
    raise SystemExit("Archive too large")
if hashlib.sha256(archive.read_bytes()).hexdigest() != checks["archiveSha256"]:
    raise SystemExit("Archive digest mismatch")
with tarfile.open(archive, "r:gz") as tar:
    members = tar.getmembers()
    if len(members) > 100_000 or sum(m.size for m in members) > 3 * 1024**3:
        raise SystemExit("Archive member/size limit")
    seen = set()
    for m in members:
        n = m.name.removeprefix("./")
        if n in ("", ".") and m.isdir():
            continue
        if n in seen or n.startswith("/") or "\\" in n or any(p in ("", ".", "..") for p in n.split("/")):
            raise SystemExit("Unsafe or duplicate archive path")
        seen.add(n)
        if n.split("/")[0] not in {"app", "runtime", "node_modules", "tools", "bin", "meta", "package.json", "release-manifest.json"}:
            raise SystemExit("Unexpected archive root")
        if not (m.isdir() or m.isfile() or m.issym()) or m.islnk() or m.mode & 0o7000:
            raise SystemExit("Special archive member")
        if m.issym():
            resolved = posixpath.normpath(posixpath.join(posixpath.dirname(n), m.linkname))
            if m.linkname.startswith("/") or resolved == ".." or resolved.startswith("../"):
                raise SystemExit("External archive link")
    # Links in this format are package-directory aliases; disallow archive writes
    # below an alias regardless of member ordering.
    links = {m.name.removeprefix("./") for m in members if m.issym()}
    for n in seen:
        if any(str(parent) in links for parent in pathlib.PurePosixPath(n).parents):
            raise SystemExit("Archive writes through a link")
    target.mkdir()  # must be new; never overwrite or clean a pre-existing target
    # Path/link/type checks above preserve file modes needed by the manifest.
    tar.extractall(target, filter="fully_trusted")
manifest = target / "release-manifest.json"
if hashlib.sha256(manifest.read_bytes()).hexdigest() != checks["manifestSha256"]:
    raise SystemExit("Manifest digest mismatch")
print(json.dumps({"archiveVerified": True, "commit": checks["commit"], "sourceTree": checks["sourceTree"]}))
