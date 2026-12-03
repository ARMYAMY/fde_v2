#!/usr/bin/env bash
set -euo pipefail

# This runs only in the hosted runner's offline, resource-limited container.
# The disposable workspace is the only writable tree; nothing is removed.
mkdir /scratch/workspace /scratch/tmp /scratch/home /scratch/cache
cp -a --no-preserve=ownership /source/. /scratch/workspace/
cp -a --no-preserve=ownership /dependencies/node_modules /scratch/workspace/node_modules
cd /scratch/workspace
mkdir /scratch/type-baseline
cp -a --no-preserve=ownership /type-baseline-source/. /scratch/type-baseline/
ln -s /scratch/workspace/node_modules /scratch/type-baseline/node_modules

# The image prepared packages without running install hooks. Build the native
# SQLite dependency here, offline, using the Node headers already in the image.
env -i PATH=/usr/local/bin:/usr/bin:/bin \
  HOME=/scratch/home TMPDIR=/scratch/tmp \
  npm_config_cache=/scratch/cache npm_config_build_from_source=true \
  npm_config_nodedir=/usr/local \
  npm rebuild better-sqlite3 --offline

case "${FDE_CI_LANE:-}" in
all|all|backend|quality|browser)
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
    FDE_CI_LANE="$FDE_CI_LANE" \
    node scripts/ci/run-foundation.mjs
  ;;
deployment)
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  FDE_RELEASE_COMMIT="$FDE_RELEASE_COMMIT" FDE_SOURCE_TREE="$FDE_SOURCE_TREE" node scripts/ci/build-release.mjs
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  python3 tests/https_cutover.py
  ;;
*) echo 'Unknown CI lane' >&2; exit 1 ;;
esac
