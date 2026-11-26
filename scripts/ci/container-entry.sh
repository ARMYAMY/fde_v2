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

if [ "${FDE_VM_ROLLBACK_ONLY:-0}" != 1 ]; then
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
    node scripts/ci/run-foundation.mjs
  # 前端组件回归此前不在 CI：单独配置运行 tests/**/*.test.tsx。
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
    ./node_modules/.bin/vitest run --config vitest.ui.config.ts
  # Lint is a hard gate too: previously CI could be green with eslint errors.
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
    ./node_modules/.bin/eslint .
fi

env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  FDE_RELEASE_COMMIT="$FDE_RELEASE_COMMIT" FDE_SOURCE_TREE="$FDE_SOURCE_TREE" node scripts/ci/build-release.mjs
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  python3 tests/https_cutover.py
