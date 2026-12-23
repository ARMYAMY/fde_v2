#!/usr/bin/env bash
set -euo pipefail

# This runs only in the hosted runner's offline, resource-limited container.
# The disposable workspace is the only writable tree; nothing is removed.
prepare_started=$SECONDS
mkdir /scratch/workspace /scratch/tmp /scratch/home /scratch/cache
cp -a --no-preserve=ownership /source/. /scratch/workspace/
cp -a --no-preserve=ownership /dependencies/node_modules /scratch/workspace/node_modules
cd /scratch/workspace
mkdir /scratch/type-baseline
cp -a --no-preserve=ownership /type-baseline-source/. /scratch/type-baseline/
ln -s /scratch/workspace/node_modules /scratch/type-baseline/node_modules
echo "FDE_PREP_TIMING copy-and-baseline seconds=$((SECONDS-prepare_started))"

# The dependency-only image compiled SQLite in a BuildKit network=none step.
# Verify Node/ABI, lockfile and binary bytes, then load it inside this bounded,
# offline container. A cache hit never skips the current candidate's tests.
native_started=$SECONDS
env -i PATH=/usr/local/bin:/usr/bin:/bin \
  HOME=/scratch/home TMPDIR=/scratch/tmp \
  node scripts/ci/native-cache.mjs verify /dependencies/native-build.json
echo "FDE_PREP_TIMING native-cache-verify seconds=$((SECONDS-native_started))"

case "${FDE_CI_LANE:-}" in
all|backend|quality|browser)
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
    FDE_CI_LANE="$FDE_CI_LANE" \
    FDE_BROWSER_SHARD="${FDE_BROWSER_SHARD:-}" FDE_BROWSER_SCOPE="${FDE_BROWSER_SCOPE:-full}" \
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
