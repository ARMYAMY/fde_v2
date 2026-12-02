#!/usr/bin/env bash
# Runs only on an ephemeral Actions runner, after the archive has been verified.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux ]]
: "${FDE_RELEASE_COMMIT:?}" "${FDE_SOURCE_TREE:?}" "${RUNNER_TEMP:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}"
release="$RUNNER_TEMP/integration-relocated-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
output="$RUNNER_TEMP/integration-package-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
harness="$GITHUB_WORKSPACE/scripts/ci/integration-release/business"
run_dir=$(mktemp -d "$RUNNER_TEMP/fde-business.XXXXXXXX")
# Each process runs as nobody. Only dedicated synthetic directories are writable.
for name in live restored checkpoint receipt; do
  sudo install -d -o 65534 -g 65534 -m 0700 "$run_dir/$name"
done

export FDE_PROBE_USERNAME=integration-admin
FDE_PROBE_PASSWORD_INITIAL="Fde!8-$(openssl rand -hex 24)"
FDE_PROBE_PASSWORD_NEW="Fde!9-$(openssl rand -hex 24)"
export FDE_PROBE_PASSWORD_INITIAL FDE_PROBE_PASSWORD_NEW
common=(--init --read-only --user 65534:65534 --cap-drop ALL --security-opt no-new-privileges
        --cpus 2 --memory 3g --memory-swap 3g --pids-limit 256
        --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777)
app=( "${common[@]}" --network none --env FDE_INTEGRATION_CI=1 --env FDE_RELEASE_COMMIT --env FDE_SOURCE_TREE
      --mount "type=bind,src=$release,dst=/relocated/fde,readonly"
      --mount "type=bind,src=$harness/app-rehearsal.mjs,dst=/harness/app-rehearsal.mjs,readonly" )
entry=(fde-integration-clean /relocated/fde/runtime/node /harness/app-rehearsal.mjs)
app_id=
stop_app() {
  docker stop --time 20 "$app_id" >/dev/null
  local state
  state=$(docker inspect -f '{{.State.ExitCode}}:{{.State.OOMKilled}}' "$app_id")
  app_id=
  [[ "$state" == 0:false || "$state" == 143:false ]] || { echo "Unexpected app shutdown: $state" >&2; return 1; }
}
trap 'if [[ -n "$app_id" ]]; then docker stop --time 20 "$app_id" >/dev/null || true; fi' EXIT

start_app() {
  local phase=$1 folder=$2
  shift 2
  app_id=$(docker run -d "${app[@]}" --mount "type=bind,src=$run_dir/$folder,dst=/data" "$@" "${entry[@]}" serve "$phase")
  # Probe the running release itself. The network namespace exposes only loopback.
  if ! docker exec "$app_id" /relocated/fde/runtime/node --input-type=module -e '
    for (let n = 0; n < 120; n++) {
      try {
        const r = await fetch("http://127.0.0.1:18080/", {signal: AbortSignal.timeout(1000)});
        if (r.ok && (await r.text()).includes("/assets/")) process.exit(0);
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    process.exit(1);'; then
    echo "Packaged app failed readiness during $phase" >&2
    docker inspect -f 'App status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$app_id" >&2
    docker logs "$app_id" 2>&1 | grep -E '^FDE_BUSINESS_ERROR [a-zA-Z0-9_-]+$' >&2 || true
    return 1
  fi
}
browser() {
  local phase=$1 receipt_mode=""
  shift
  if [[ "$phase" == restore ]]; then receipt_mode=",readonly"; fi
  docker run --rm "${common[@]}" --shm-size 256m --network "container:$app_id" \
    --env HOME=/tmp --env TMPDIR=/tmp --env FDE_PROBE_USERNAME --env FDE_PROBE_PASSWORD_NEW "$@" \
    --mount "type=bind,src=$harness/browser.cjs,dst=/harness/browser.cjs,readonly" \
    --mount "type=bind,src=$run_dir/receipt,dst=/receipt${receipt_mode}" \
    fde-business-browser timeout --kill-after=5s 240s node /harness/browser.cjs "$phase" http://127.0.0.1:18080 /receipt/expected.json
}

start_app first live --env FDE_PROBE_USERNAME --env FDE_PROBE_PASSWORD_INITIAL
browser create --env FDE_PROBE_PASSWORD_INITIAL
stop_app

docker run --rm "${app[@]}" --mount "type=bind,src=$run_dir/live,dst=/data,readonly" \
  --mount "type=bind,src=$run_dir/checkpoint,dst=/checkpoint" "${entry[@]}" backup
start_app restored restored --mount "type=bind,src=$run_dir/checkpoint,dst=/checkpoint,readonly"
browser restore
stop_app

# Only this small result is retained; credentials, browser state and backup stay on the ephemeral runner.
python3 - "$output" <<'PY'
import json, os, pathlib, sys
out = pathlib.Path(sys.argv[1])
checks = json.loads((out / "release-checksums.json").read_text())
assert checks["commit"] == os.environ["FDE_RELEASE_COMMIT"]
assert checks["sourceTree"] == os.environ["FDE_SOURCE_TREE"]
report = {k: checks[k] for k in ("commit", "sourceTree", "archiveSha256")}
report.update(status="passed", transport="loopback HTTP", account="synthetic",
              projectCreatedVia="authenticated project API", browserAttachment="upload and download",
              recovery="fresh container and data directory, new browser login and attachment byte comparison")
with (out / "business-rehearsal-report.json").open("x") as stream:
    json.dump(report, stream, indent=2)
print("FDE_BUSINESS_REHEARSAL " + json.dumps(report))
PY
