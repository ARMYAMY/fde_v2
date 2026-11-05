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
printf '%s\n' 'CHECK_START offline SQLite native preparation'
env -i PATH=/usr/local/bin:/usr/bin:/bin \
  HOME=/scratch/home TMPDIR=/scratch/tmp \
  npm_config_cache=/scratch/cache npm_config_build_from_source=true \
  npm_config_nodedir=/usr/local \
  npm rebuild better-sqlite3 --offline
printf '%s\n' 'CHECK_PASSED offline SQLite native preparation'

env -i PATH=/usr/local/bin:/usr/bin:/bin \
  HOME=/scratch/home TMPDIR=/scratch/tmp \
  node scripts/ci/run-foundation.mjs
