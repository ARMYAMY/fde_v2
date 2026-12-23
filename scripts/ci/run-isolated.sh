#!/usr/bin/env bash
set -euo pipefail
case "${FDE_CI_LANE:?}" in all|backend|quality|browser|deployment) ;; *) exit 1 ;; esac
source_dir="${RUNNER_TEMP}/fde-source-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
baseline_dir="${RUNNER_TEMP}/fde-type-baseline-${GITHUB_RUN_ID}"
rollback_dir="${RUNNER_TEMP}/fde-https-rollback-${GITHUB_RUN_ID}"
mkdir "$source_dir" "$baseline_dir" "$rollback_dir"
git archive HEAD | tar -x -C "$source_dir"
if [[ "$FDE_CI_LANE" == quality || "$FDE_CI_LANE" == all ]]; then
  test "$(git -C .ci-type-baseline rev-parse HEAD)" = 86c2fe3e5d4b14e5bc5130ef7bbb1afcac6eb653
  git -C .ci-type-baseline archive HEAD | tar -x -C "$baseline_dir"
  printf '%s\n' 86c2fe3e5d4b14e5bc5130ef7bbb1afcac6eb653 > "$baseline_dir/approved-commit.txt"
fi
if [[ "$FDE_CI_LANE" == deployment ]]; then
  test "$(git -C .ci-https-rollback rev-parse HEAD)" = 8621c85919bcb648353be4f448ab0f9b2ccb53fc
  git -C .ci-https-rollback archive HEAD | tar -x -C "$rollback_dir"
fi
echo "FDE_CHECK_CONTEXT lane=$FDE_CI_LANE candidate=$GITHUB_SHA tree=$(git rev-parse 'HEAD^{tree}')"
docker image inspect fde-test-tools --format '{{.Id}}'
lane_timeout=900s
if [[ "$FDE_CI_LANE" == browser ]]; then
  lane_timeout=1200s
fi
docker run --name fde-checks --init --network none --read-only \
  --cpus 2 --memory 5g --memory-swap 5g --pids-limit 512 --shm-size 256m \
  --cap-drop ALL --security-opt no-new-privileges \
  --ulimit nofile=2048:2048 --ulimit fsize=134217728:134217728 \
  --tmpfs /scratch:rw,exec,nosuid,nodev,size=3g,mode=1777 \
  --mount "type=bind,src=${source_dir},dst=/source,readonly" \
  --env FDE_CI_LANE --env FDE_VM_ROLLBACK_ONLY --volume /vm-fixture \
  --env FDE_BROWSER_SHARD --env FDE_BROWSER_SCOPE \
  --mount "type=bind,src=${rollback_dir},dst=/rollback-src,readonly" \
  --tmpfs /release-output:rw,nosuid,nodev,size=96m,mode=1777 \
  --env FDE_RELEASE_COMMIT="$GITHUB_SHA" --env FDE_SOURCE_TREE="$(git rev-parse 'HEAD^{tree}')" \
  --mount "type=bind,src=${baseline_dir},dst=/type-baseline-source,readonly" \
  --workdir /scratch fde-test-tools \
  timeout --kill-after=10s "$lane_timeout" bash /source/scripts/ci/container-entry.sh \
  2>&1 | python3 scripts/ci/stream-log.py "${RUNNER_TEMP}/fde-checks.log"
