#!/usr/bin/env bash
set -euo pipefail
test "${FDE_INTEGRATION_CI:-}" = 1
mkdir /scratch/workspace /scratch/home /scratch/tmp /scratch/cache
cp -a --no-preserve=ownership /source/. /scratch/workspace/
cp -a --no-preserve=ownership /dependencies/node_modules /scratch/workspace/node_modules
cd /scratch/workspace
env -i PATH=/opt/node/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  npm_config_cache=/scratch/cache npm_config_build_from_source=true npm_config_nodedir=/opt/node \
  npm rebuild better-sqlite3 --offline
env -i PATH=/opt/node/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  FDE_INTEGRATION_CI=1 node --test scripts/ci/integration-release/policy.test.mjs
env -i PATH=/opt/node/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  FDE_INTEGRATION_CI=1 FDE_RELEASE_COMMIT="$FDE_RELEASE_COMMIT" FDE_SOURCE_TREE="$FDE_SOURCE_TREE" \
  FDE_RUN_ID="$FDE_RUN_ID" FDE_RUN_ATTEMPT="$FDE_RUN_ATTEMPT" FDE_BUILD_IMAGE_ID="$FDE_BUILD_IMAGE_ID" \
  node scripts/ci/integration-release/build.mjs
