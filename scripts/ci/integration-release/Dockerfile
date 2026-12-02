FROM ubuntu:24.04@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a AS runtime
# Target OS prerequisites, not application dependencies. The clean rehearsal
# image below contains neither Node, source, npm, pnpm nor a dependency cache.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates libstdc++6 libgcc-s1 libfontconfig1 libfreetype6 fonts-dejavu-core \
 && dpkg-query -W -f='${Package}=${Version}\n' > /fde-os-packages.txt

FROM runtime AS prepare
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    curl xz-utils python3 make g++ binutils
COPY scripts/ci/integration-release/runtime-lock.json /runtime-lock.json
# Fixed official Node archive; do not use a floating Node major or host runtime.
RUN python3 - <<'PY'
import hashlib,json,pathlib,urllib.request,tarfile
lock=json.load(open('/runtime-lock.json'))
archive=pathlib.Path('/node.tar.xz')
with urllib.request.urlopen('https://nodejs.org/dist/v'+lock['nodeVersion']+'/'+lock['nodeArchive'], timeout=90) as src:
    archive.write_bytes(src.read())
assert hashlib.sha256(archive.read_bytes()).hexdigest()==lock['nodeArchiveSha256'], 'Node digest mismatch'
with tarfile.open(archive) as tar:
    tar.extractall('/opt', filter='data')
pathlib.Path('/opt/node').symlink_to('/opt/node-v'+lock['nodeVersion']+'-linux-x64')
PY
ENV PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
RUN npm install --global pnpm@9.15.9 --ignore-scripts
WORKDIR /dependencies
COPY package.json pnpm-lock.yaml ./
# No repository source and no dependency lifecycle scripts in networked prepare.
RUN pnpm install --frozen-lockfile --ignore-scripts
WORKDIR /scratch
