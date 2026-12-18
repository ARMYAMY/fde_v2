#!/bin/bash
# Sourced only by run.sh inside its already-guarded disposable VM.
set -euo pipefail
proxy_unit=fde-integration-proxy.service
proxy_templates=$GITHUB_WORKSPACE/deploy/integration-nginx
entry_probe=$GITHUB_WORKSPACE/scripts/ci/integration-release/systemd-vm/entry-probe.py
[[ $(systemctl show -p LoadState --value "$proxy_unit") == not-found ]] || fail existing-proxy
if getent passwd fde-proxy >/dev/null || getent group fde-proxy >/dev/null; then fail existing-proxy-account; fi
[[ -n ${FDE_VM_NGINX:-} && "$FDE_VM_NGINX" == "$RUNNER_TEMP/"* && -x "$FDE_VM_NGINX" ]] || fail nginx-preparation
[[ ! -e /usr/local/libexec/fde-vm-nginx ]] || fail existing-vm-nginx
sudo install -o root -g root -m 0755 "$FDE_VM_NGINX" /usr/local/libexec/fde-vm-nginx
sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin fde-proxy
sudo install -d -o root -g fde-proxy -m 0750 /etc/fde/tls
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=10.254.228.2 \
  -addext subjectAltName=IP:10.254.228.2 -keyout "$work/tls.key" -out "$work/tls.crt" >/dev/null 2>&1
sudo install -o root -g fde-proxy -m 0640 "$work/tls.key" /etc/fde/tls/integration.key
sudo install -o root -g fde-proxy -m 0640 "$work/tls.crt" /etc/fde/tls/integration.crt
python3 "$proxy_templates/render.py" --address 10.254.228.2 --hostname 10.254.228.2 --output "$work/nginx.conf"
sudo install -o root -g root -m 0644 "$work/nginx.conf" /etc/fde/nginx.conf
sudo install -o root -g root -m 0644 "$proxy_templates/$proxy_unit" "/etc/systemd/system/$proxy_unit"
sudo install -d -m 0755 "/etc/systemd/system/$proxy_unit.d"
{
  printf '[Service]\nNetworkNamespacePath=/run/netns/%s\n' "$server_net"
  printf 'ExecStartPre=\nExecStartPre=/usr/local/libexec/fde-vm-nginx -e stderr -t -c /etc/fde/nginx.conf\n'
  printf 'ExecStart=\nExecStart=/usr/local/libexec/fde-vm-nginx -e stderr -c /etc/fde/nginx.conf -g "daemon off;"\n'
} >"$work/proxy-vm.conf"
sudo install -o root -g root -m 0644 "$work/proxy-vm.conf" "/etc/systemd/system/$proxy_unit.d/vm.conf"
proxy_installed=yes
sudo systemctl daemon-reload
if ! sudo systemctl start "$proxy_unit"; then
  # This unit has not served any request yet and its config/cert are synthetic.
  # Preserve its parser/startup diagnosis, never dump the application's journal.
  sudo journalctl -b --no-pager -n 30 -o cat -u "$proxy_unit"
  fail proxy-start
fi
proxy_pid=$(systemctl show "$proxy_unit" -p MainPID --value)
[[ "$proxy_pid" =~ ^[1-9][0-9]*$ ]] || fail missing-proxy-pid
[[ $(sudo awk '/^Uid:/{print $3}' "/proc/$proxy_pid/status") == "$(id -u fde-proxy)" ]] || fail root-proxy
for ((i=0;i<100;i++)); do
  if sudo ip netns exec "$server_net" ss -ltnH 'sport = :443' | grep -q .; then break; fi
  sleep .1
done
sudo ip netns exec "$server_net" ss -ltnH 'sport = :443' | grep -q . || fail proxy-listener

export FDE_TLS_CA=$work/tls.crt
entry_probe() {
  sudo --preserve-env=FDE_TLS_CA,FDE_PROBE_USERNAME,FDE_PROBE_PASSWORD_NEW,FDE_TEST_RECEIPT \
    ip netns exec "$client_net" /usr/bin/python3 "$entry_probe" "$1"
}

# Separate proxy transport contract: a one-request synthetic echo on the exact
# upstream socket, then fully exit it before starting the real packaged app.
cat >"$work/header-echo.py" <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
class Echo(BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps(dict((key.lower(), value) for key, value in self.headers.items())).encode()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *_args):
        pass
server = HTTPServer(('127.0.0.1', 18080), Echo)
server.timeout = 30
server.handle_request()
server.server_close()
PY
sudo ip netns exec "$server_net" /usr/bin/python3 "$work/header-echo.py" &
echo_pid=$!
for ((i=0;i<50;i++)); do
  if sudo ip netns exec "$server_net" ss -ltnH 'sport = :18080' | grep -q .; then break; fi
  sleep .1
done
entry_probe headers
wait "$echo_pid"
sudo systemctl start "$unit"
await_app
sudo /usr/bin/python3 - "$app_pid" <<'PY'
from pathlib import Path
import sys
environment = dict(entry.split(b'=', 1) for entry in (Path('/proc') / sys.argv[1] / 'environ').read_bytes().split(b'\0') if b'=' in entry)
assert environment.get(b'NO_PROXY') == b'127.0.0.1,localhost'
assert environment.get(b'NODE_USE_ENV_PROXY') == b'1'
print('FDE_ENTRY_ENV before-node passed')
PY
entry_probe upload

sudo install -o root -g root -m 0755 "$templates/release.sh" /usr/local/libexec/fde-integration-release
sudo install -o root -g root -m 0644 "$templates/release.py" /usr/local/libexec/fde-integration-release.py
next_release=/data/fde/releases/$FDE_RELEASE_COMMIT/$GITHUB_RUN_ID-$((GITHUB_RUN_ATTEMPT + 1000))
bad_release=/data/fde/releases/$FDE_RELEASE_COMMIT/$GITHUB_RUN_ID-$((GITHUB_RUN_ATTEMPT + 2000))
sudo install -d -m 0755 "$next_release" "$bad_release"
sudo cp -a --no-preserve=ownership "$relocated/." "$next_release/"
# Existing candidate root with an invalid manifest, no copied runtime is needed.
printf '{}\n' | sudo tee "$bad_release/release-manifest.json" >/dev/null
sudo chmod 0444 "$bad_release/release-manifest.json"
sudo -u fde test ! -w "$base"
sudo -u fde test ! -w "$next_release"

controller=/usr/local/libexec/fde-integration-release
old_pid=$app_pid
release_diagnostic() {
  grep -E '^FDE_RELEASE_(REFUSED [a-z-]+|FAILED [a-z-]+ [a-zA-Z0-9.-]+|DIAG [a-z-]+ [a-z-]+|RECORD_FAILED [a-z-]+)$|^FDE_RECORD_IO_(PASS [a-z-]+ faults=[0-9]+ stops=[0-9]+ starts=[0-9]+/[0-9]+|STATE [a-z-]+ result=[0-9]+ faults=[0-9]+ stops=[0-9]+ starts=[0-9]+/[0-9]+ pid=[a-z]+|ERROR probe-failed-[a-z]+)$' "$1" || :
}
refuse_release() {
  local expected_code=$1 target=$2 expected=$3
  if sudo "$controller" switch "$target" "$expected" >"$work/release-refusal" 2>&1; then fail accepted-invalid-release; fi
  grep -Fx "FDE_RELEASE_REFUSED $expected_code" "$work/release-refusal" >/dev/null || {
    release_diagnostic "$work/release-refusal"; fail wrong-release-refusal;
  }
  [[ $(systemctl show "$unit" -p MainPID --value) == "$old_pid" && $(readlink -e "$base/current") == "$release" ]] || fail refused-but-mutated
}
refuse_release current-conflict "$next_release" "$bad_release"
refuse_release invalid-manifest "$bad_release" "$release"
sudo chmod 0777 "$bad_release"
refuse_release untrusted-path "$bad_release" "$release"
sudo chmod 0755 "$bad_release"
sudo chmod u+w "$next_release/app/public/index.html"
printf '\n<!-- synthetic tamper -->\n' | sudo tee -a "$next_release/app/public/index.html" >/dev/null
sudo chmod u-w "$next_release/app/public/index.html"
refuse_release command-failed "$next_release" "$release"
# Restore exactly one synthetic file, preserving its original recorded mode.
sudo cp --preserve=mode --no-preserve=ownership "$relocated/app/public/index.html" "$next_release/app/public/index.html"
sudo cp --preserve=all "$database.fde-bootstrap.json" "$work/bootstrap-marker"
printf '{}\n' | sudo tee "$database.fde-bootstrap.json" >/dev/null
refuse_release command-failed "$next_release" "$release"
sudo cp --preserve=all "$work/bootstrap-marker" "$database.fde-bootstrap.json"
sudo install -d -m 0700 /run/fde-release
sudo bash -c 'exec 9>/run/fde-release/integration.lock; flock -n 9; touch "$1"; sleep 5' _ "$work/lock-held" &
lock_pid=$!
for ((i=0;i<100;i++)); do
  [[ -e "$work/lock-held" ]] && break
  sleep .1
done
[[ -f "$work/lock-held" ]] || fail lock-not-held
refuse_release release-busy "$next_release" "$release"
wait "$lock_pid" || :
# sudo may fork its child: wait for flock to become available rather than
# assuming terminating its foreground process released the actual lock.
for ((i=0;i<60;i++)); do
  if sudo flock -n /run/fde-release/integration.lock true; then break; fi
  sleep .1
done
sudo install -d -m 0700 "$work/record-escape"
sudo ln -s "$work/record-escape" /data/fde/.deployment
refuse_release untrusted-path "$next_release" "$release"
[[ ! -e "$work/record-escape/records" ]] || fail record-path-escaped
# Retain this one synthetic bad link for inspection, never unlink or bulk-clean.
sudo mv -T /data/fde/.deployment /data/fde/.deployment-vm-rejected
sudo "$controller" switch "$next_release" "$release"
[[ $(readlink -e "$base/current") == "$next_release" ]] || fail switch-pointer
new_pid=$(systemctl show "$unit" -p MainPID --value)
[[ "$new_pid" != "$old_pid" ]] || fail switch-pid
entry_probe read
sudo "$controller" rollback "$release" "$next_release"
entry_probe read

# Fail only a selected release's ExecStartPre in a CI-only drop-in, without
# corrupting the package or introducing production test bypasses.
cat >"$work/fault.sh" <<'SH'
#!/bin/bash
set -euo pipefail
target=$(readlink -e /data/fde/environments/integration/current)
! grep -Fxq "$target" /etc/fde/vm-rejected-releases
SH
sudo install -o root -g root -m 0755 "$work/fault.sh" /usr/local/libexec/fde-vm-fault
printf '[Service]\nExecStartPre=/usr/local/libexec/fde-vm-fault\n' >"$work/fault.conf"
sudo install -o root -g root -m 0644 "$work/fault.conf" "/etc/systemd/system/$unit.d/fault.conf"
printf '%s\n' "$next_release" | sudo tee /etc/fde/vm-rejected-releases >/dev/null
sudo systemctl daemon-reload
if sudo "$controller" switch "$next_release" "$release" >"$work/failed-switch" 2>&1; then fail false-success-on-recovery; fi
grep -F 'FDE_RELEASE_FAILED candidate-failed-old-restored ' "$work/failed-switch" >/dev/null || {
  release_diagnostic "$work/failed-switch"; fail no-recovery-result;
}
[[ $(readlink -e "$base/current") == "$release" ]] || fail recovery-pointer
entry_probe read
printf '%s\n' "$release" "$next_release" | sudo tee /etc/fde/vm-rejected-releases >/dev/null
if sudo "$controller" switch "$next_release" "$release" >"$work/failed-recovery" 2>&1; then fail false-success-on-failed-recovery; fi
grep -F 'FDE_RELEASE_FAILED recovery-failed-manual-intervention ' "$work/failed-recovery" >/dev/null || {
  release_diagnostic "$work/failed-recovery"; fail no-failed-recovery-result;
}
[[ $(readlink -e "$base/current") == "$release" && $(systemctl show "$unit" -p MainPID --value) == 0 ]] || fail failed-recovery-state
# The unique VM owns this fault configuration. Clear its contents explicitly;
# retain the files and all release records for inspection, no cleanup deletion.
sudo truncate -s 0 /etc/fde/vm-rejected-releases
sudo systemctl reset-failed "$unit"
sudo systemctl start "$unit"
await_app
entry_probe read
[[ $(sudo sha256sum "$base/.env" | cut -d' ' -f1) == "$config_sha" ]] || fail config-replaced

# Reproduce the review's failure on its exact old controller, then execute the
# patched controller against real systemd/processes. Only record write/fsync is
# injected; package validation, stop, current replacement and startup are real.
record_probe=$GITHUB_WORKSPACE/scripts/ci/integration-release/systemd-vm/record-io-probe.py
git show 3d162842de927f9b92ff718461c6683359a356e5:deploy/integration-systemd/release.py >"$work/reviewed-controller.py"
record_case() {
  local case=$1 status=$2 subject=/usr/local/libexec/fde-integration-release.py log="$work/record-$1.log"
  if [[ "$case" == baseline-write ]]; then subject="$work/reviewed-controller.py"; fi
  if ! sudo --preserve-env=GITHUB_ACTIONS,GITHUB_REPOSITORY,FDE_RUNNER_ENVIRONMENT,RUNNER_TEMP \
      /usr/bin/python3 "$record_probe" "$case" "$subject" "$next_release" "$release" >"$log" 2>&1; then
    release_diagnostic "$log"; fail "record-io-$case"
  fi
  grep -F "FDE_RECORD_IO_PASS $case " "$log" || fail missing-record-io-proof
  if [[ "$case" != baseline-write && "$case" != prepared-write ]]; then
    grep -F "FDE_RELEASE_FAILED $status " "$log" >/dev/null || { release_diagnostic "$log"; fail record-io-outcome; }
    grep -Fx 'FDE_RELEASE_RECORD_FAILED record-io-failed' "$log" >/dev/null || fail missing-record-io-diagnostic
  elif [[ "$case" == prepared-write ]]; then
    grep -Fx 'FDE_RELEASE_REFUSED record-io-failed' "$log" >/dev/null || fail prepared-not-refused
  fi
  if [[ "$case" == baseline-write || "$case" == recovery-fsync ]]; then
    sudo truncate -s 0 /etc/fde/vm-rejected-releases
    # Failed units are retained; inactive units need no reset-failed operation.
    if [[ $(systemctl show "$unit" -p ActiveState --value) == failed ]]; then sudo systemctl reset-failed "$unit"; fi
    sudo systemctl start "$unit"
    await_app
  fi
  entry_probe read
}
record_case baseline-write baseline-stopped
record_case prepared-write refused
record_case after-stop-write candidate-failed-old-restored
record_case after-stop-fsync candidate-failed-old-restored
printf '%s\n' "$next_release" | sudo tee /etc/fde/vm-rejected-releases >/dev/null
record_case candidate-write candidate-failed-old-restored
record_case recovered-final-fsync candidate-failed-old-restored
printf '%s\n' "$release" "$next_release" | sudo tee /etc/fde/vm-rejected-releases >/dev/null
record_case recovery-fsync recovery-failed-manual-intervention
[[ $(sudo sha256sum "$base/.env" | cut -d' ' -f1) == "$config_sha" ]] || fail record-io-config-replaced
sudo systemctl stop "$proxy_unit" "$unit"
python3 - "$output" "$FDE_VM_NGINX" <<'PY'
import hashlib, json, os, pathlib, subprocess, sys
out = pathlib.Path(sys.argv[1])
checks = json.loads((out / 'release-checksums.json').read_text())
report = {key: checks[key] for key in ('commit', 'sourceTree', 'archiveSha256')}
binary = pathlib.Path(sys.argv[2])
report.update(status='passed', nginxBinarySha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
              nginxVersion=subprocess.check_output([str(binary), '-v'], stderr=subprocess.STDOUT, text=True).strip(),
              network='dedicated server/client namespaces, no default route', databaseRollback='not attempted',
              versionCoverage='same-source release copies; not cross-version compatibility',
              cases=['tls-ca-verification', 'proxy-header-overwrite', 'foreign-host-refused', 'body-limit',
                     'environment-loaded-before-node', 'bounded-https-readiness', 'https-page-static-assets',
                     'loopback-only-upstream', 'non-root-proxy', 'secure-cookie-login', 'anonymous-upload-download-refused',
                     'upload-download-sha256', 'current-conflict-before-stop', 'invalid-manifest-before-stop',
                     'untrusted-release-refused', 'tampered-file-refused', 'unknown-db-marker-refused',
                     'concurrent-release-refused', 'record-symlink-no-write',
                     'switch-fresh-login-read-attachment', 'explicit-rollback',
                     'failed-start-old-restored-nonzero', 'failed-recovery-nonzero', 'config-preserved',
                     'record-io-reviewed-baseline-reproduced', 'record-io-prepared-refused-without-stop',
                     'record-io-after-stop-write-restored', 'record-io-after-stop-fsync-restored',
                     'record-io-candidate-failed-write-restored', 'record-io-final-fsync-outcome-preserved',
                     'record-io-recovery-failed-fsync-nonzero'])
with (out / 'entry-release-report.json').open('x') as stream:
    json.dump(report, stream)
print('FDE_ENTRY_RELEASE_PASS ' + json.dumps(report))
PY
