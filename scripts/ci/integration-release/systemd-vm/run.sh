#!/usr/bin/env bash
# Disposable GitHub-hosted VM only. The two ext4 filesystems are created in
# exclusive image files before attaching a loop device; no host disk is formatted.
set -euo pipefail
umask 077

fail() { printf 'FDE_SYSTEMD_VM_FAILED %s\n' "$1" >&2; exit 1; }
[[ ${GITHUB_ACTIONS:-} == true && ${FDE_RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${GITHUB_REPOSITORY:-} == ARMYAMY/fde_v2 &&
   ${RUNNER_OS:-} == Linux && ${RUNNER_ARCH:-} == X64 && $EUID -ne 0 ]] || fail runner
python3 "$GITHUB_WORKSPACE/scripts/ci/source-policy.py" --check-vm-workflow || fail workflow
[[ $(. /etc/os-release && echo "$ID:$VERSION_ID") == ubuntu:24.04 &&
   $(cat /proc/1/comm) == systemd ]] && systemd-detect-virt --vm --quiet || fail vm
[[ ${GITHUB_RUN_ID:-} =~ ^[1-9][0-9]*$ && ${GITHUB_RUN_ATTEMPT:-} =~ ^[1-9][0-9]*$ &&
   ${FDE_RELEASE_COMMIT:-} =~ ^[a-f0-9]{40}$ && ${FDE_SOURCE_TREE:-} =~ ^[a-f0-9]{40}$ &&
   $(pwd -P) == "$GITHUB_WORKSPACE" && $(git rev-parse HEAD) == "$FDE_RELEASE_COMMIT" &&
   $(git rev-parse 'HEAD^{tree}') == "$FDE_SOURCE_TREE" ]] || fail candidate

unit=fde-integration.service
check_uuid=/etc/fde/integration-data.uuid
wrapper=/usr/local/libexec/fde-integration-start
templates=$GITHUB_WORKSPACE/deploy/integration-systemd
probe=$GITHUB_WORKSPACE/scripts/ci/integration-release/systemd-vm/probe.py
relocated=$RUNNER_TEMP/integration-relocated-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
output=$RUNNER_TEMP/integration-package-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
base=/data/fde/environments/integration
release=/data/fde/releases/$FDE_RELEASE_COMMIT/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
database=$base/data/db/fde_training.db

sudo -n true
[[ $(systemctl show -p LoadState --value "$unit") == not-found ]] || fail existing-unit
if getent passwd fde >/dev/null || getent group fde >/dev/null; then fail existing-account; fi
for path in /data /etc/fde "/etc/systemd/system/$unit" "$wrapper"; do
  [[ ! -e "$path" && ! -L "$path" ]] || fail existing-path
done
[[ -d "$relocated" && -d "$output" && -f "$output/release-checksums.json" ]] || fail missing-package
work=$(mktemp -d "$RUNNER_TEMP/fde-mount-vm.XXXXXXXX")
right_loop=
wrong_loop=
unit_installed=no
proxy_installed=no
network_installed=no
server_net=fde-s-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
client_net=fde-c-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
cleanup() {
  local code=$? source
  if [[ "$code" != 0 && "$unit_installed" == yes ]]; then
    systemctl show "$unit" -p LoadState -p ActiveState -p SubState -p Result -p ExecMainStatus || :
    sudo journalctl -b --no-pager -u "$unit" -o cat |
      grep -E '^FDE_(MOUNT|RELEASE|STORAGE|CONFIG)_REFUSED [a-z-]+$|^APP_(STARTUP_FAILED|SHUTDOWN_(STOPPED|FAILED|TIMEOUT))$|^\{"status":"refused","code":"BOOTSTRAP_[A-Z_]+"\}$' | tail -10 || :
  fi
  if [[ "$unit_installed" == yes ]]; then sudo systemctl stop "$unit" || :; fi
  if [[ "$proxy_installed" == yes ]]; then sudo systemctl stop fde-integration-proxy.service || :; fi
  source=$(findmnt -rn -M /data -o SOURCE) || source=
  if [[ -n "$source" && ( "$source" == "$right_loop" || "$source" == "$wrong_loop" ) ]]; then
    sudo umount /data || :
  fi
  for device in "$right_loop" "$wrong_loop"; do
    if [[ -n "$device" ]]; then sudo losetup -d "$device" || :; fi
  done
  if [[ "$network_installed" == yes ]]; then
    sudo ip netns del "$client_net" || :
    sudo ip netns del "$server_net" || :
  fi
}
trap cleanup EXIT

right_uuid=$(cat /proc/sys/kernel/random/uuid)
wrong_uuid=$(cat /proc/sys/kernel/random/uuid)
[[ "$right_uuid" != "$wrong_uuid" ]]
# Two independent physical release copies plus >=1 GiB upload free-space guard.
right_size=$(( $(du -sb "$relocated" | cut -f1) * 3 + 1610612736 ))
truncate -s "$right_size" "$work/right.img"
truncate -s 64M "$work/wrong.img"
mkfs.ext4 -q -F -m 0 -U "$right_uuid" "$work/right.img"
mkfs.ext4 -q -F -m 0 -U "$wrong_uuid" "$work/wrong.img"
right_loop=$(sudo losetup --find --show "$work/right.img")
wrong_loop=$(sudo losetup --find --show "$work/wrong.img")
for device in "$right_loop" "$wrong_loop"; do
  [[ "$device" =~ ^/dev/loop[0-9]+$ && -b "$device" ]] || fail unexpected-device
  sudo udevadm trigger --action=change "/sys/class/block/${device##*/}"
done
sudo udevadm settle --timeout=20
[[ $(readlink -e "/dev/disk/by-uuid/$right_uuid") == "$right_loop" &&
   $(readlink -e "/dev/disk/by-uuid/$wrong_uuid") == "$wrong_loop" ]] || fail uuid-link
sudo mkdir -m 0755 /data
sudo mount -o nodev,nosuid "$right_loop" /data
[[ $(findmnt -rn -M /data -o SOURCE) == "$right_loop" ]] || fail correct-mount

sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin fde
sudo install -d -m 0755 /etc/fde
printf '%s\n' "$right_uuid" | sudo tee "$check_uuid" >/dev/null
sudo chmod 0644 "$check_uuid"
sudo install -D -o root -g root -m 0755 "$templates/start.sh" "$wrapper"
sudo install -o root -g root -m 0644 "$templates/$unit" "/etc/systemd/system/$unit"
unit_installed=yes
# Production uses one host network. Simulate that same topology inside a
# dedicated server namespace, with a second client namespace and no egress.
[[ ! -e "/run/netns/$server_net" && ! -e "/run/netns/$client_net" ]] || fail existing-namespace
sudo ip netns add "$server_net"
sudo ip netns add "$client_net"
network_installed=yes
sudo ip link add fde-vm-server type veth peer name fde-vm-client
sudo ip link set fde-vm-server netns "$server_net"
sudo ip link set fde-vm-client netns "$client_net"
sudo ip -n "$server_net" address add 10.254.228.2/30 dev fde-vm-server
sudo ip -n "$client_net" address add 10.254.228.1/30 dev fde-vm-client
for ns in "$server_net" "$client_net"; do sudo ip -n "$ns" link set lo up; done
sudo ip -n "$server_net" link set fde-vm-server up
sudo ip -n "$client_net" link set fde-vm-client up
sudo install -d -m 0755 "/etc/systemd/system/$unit.d"
printf '[Service]\nNetworkNamespacePath=/run/netns/%s\n' "$server_net" >"$work/service-vm.conf"
sudo install -o root -g root -m 0644 "$work/service-vm.conf" "/etc/systemd/system/$unit.d/vm.conf"
sudo systemctl daemon-reload
sudo install -d -m 0755 "$release" "$base/data"
sudo cp -a --no-preserve=ownership "$relocated/." "$release/"
sudo ln -s "$release" "$base/current"
sudo install -d -o fde -g fde -m 0700 "$base/data/db" "$base/data/project-files" "$base/data/tmp" "$base/logs"
sudo -u fde test ! -w "$release"
sudo -u fde test ! -w "$release/bin/fde"

export FDE_PROBE_USERNAME=integration-admin
FDE_PROBE_PASSWORD_INITIAL="Fde!8-$(openssl rand -hex 24)"
FDE_PROBE_PASSWORD_NEW="Fde!9-$(openssl rand -hex 24)"
export FDE_PROBE_PASSWORD_INITIAL FDE_PROBE_PASSWORD_NEW
export FDE_TEST_RECEIPT="$work/receipt.json"
{
  printf 'APP_SECRET=%s\n' "$(openssl rand -hex 32)"
  printf '%s\n' 'FEATURE_PROJECT_SPACE=true' 'FEATURE_PROJECT_MEMORY_WRITE=true'
  # Exercise production startup/stop registration with AI schedulers enabled.
  # This synthetic DB has no model configuration or customer documents.
  printf '%s\n' 'FEATURE_PROJECT_MEMORY_WORKER=true' 'VISIT_AI_ANALYSIS_ENABLED=true'
  printf '%s\n' 'FEATURE_OPENJIUWEN_KB_SYNC=true' 'FEATURE_OPENJIUWEN_MEMORY_AUTO=true'
  printf '%s\n' 'NODE_USE_ENV_PROXY=1' 'NO_PROXY=127.0.0.1,localhost'
} >"$work/application.env"
sudo install -o root -g fde -m 0640 "$work/application.env" "$base/.env"
config_sha=$(sudo sha256sum "$base/.env" | cut -d' ' -f1)
FDE_BOOTSTRAP_ADMIN_NAME=$FDE_PROBE_USERNAME FDE_BOOTSTRAP_ADMIN_PASSWORD=$FDE_PROBE_PASSWORD_INITIAL \
  DATABASE_PATH=$database sudo --preserve-env=FDE_BOOTSTRAP_ADMIN_NAME,FDE_BOOTSTRAP_ADMIN_PASSWORD,DATABASE_PATH \
    -u fde "$release/runtime/node" "$release/tools/bootstrap/cli.mjs" init >/dev/null

# systemd can return while its wrapper is verifying the package; wait for
# the actual application executable before entering its loopback-only namespace.
app_pid=
await_app() {
  local n exe
  for ((n=0; n<120; n++)); do
    app_pid=$(systemctl show "$unit" -p MainPID --value)
    if [[ "$app_pid" =~ ^[1-9][0-9]*$ ]]; then
      exe=$(sudo readlink "/proc/$app_pid/exe") || exe=
      if [[ "$exe" == "$release/runtime/node" ]]; then return; fi
    fi
    systemctl is-failed --quiet "$unit" && fail unit-failed
    sleep 1
  done
  fail app-start-timeout
}
session_probe() {
  # Only credentials for this synthetic VM are forwarded. Never retain tokens.
  local mode=$1 names=FDE_PROBE_USERNAME,FDE_PROBE_PASSWORD_NEW,FDE_TEST_RECEIPT,FDE_RELEASE_COMMIT,GITHUB_RUN_ID,GITHUB_RUN_ATTEMPT
  if [[ "$mode" == create ]]; then names+=,FDE_PROBE_PASSWORD_INITIAL; fi
  sudo --preserve-env="$names" nsenter --target "$app_pid" --net /usr/bin/python3 "$probe" "$mode" "$app_pid"
}
sudo systemctl start "$unit"
await_app
first_pid=$app_pid
service_group=$(systemctl show "$unit" -p ControlGroup --value)
[[ "$service_group" == "/system.slice/$unit" ]] || fail unexpected-control-group
session_probe create
unset FDE_PROBE_PASSWORD_INITIAL
echo 'FDE_SYSTEMD_VM correct-mount authenticated-create'
shutdown_cursor=$(sudo journalctl -b --no-pager -n1 --show-cursor | sed -n 's/^-- cursor: //p')
sudo systemctl restart "$unit"
sudo journalctl --sync
sudo journalctl --no-pager --after-cursor="$shutdown_cursor" -o cat -u "$unit" |
  grep -Fx 'APP_SHUTDOWN_STOPPED' >/dev/null || fail graceful-shutdown-missing
[[ ! -e /proc/$first_pid ]] || fail old-app-still-running
echo 'FDE_APP_SHUTDOWN_VM_PASS AI schedulers enabled; normal drain; old PID exited'
await_app
[[ "$app_pid" != "$first_pid" ]] || fail restart-same-pid
second_pid=$app_pid
session_probe read
echo "FDE_SYSTEMD_VM service-restart authenticated-read pid=$first_pid->$second_pid"
sudo systemctl stop "$unit"
sudo umount /data

# Include empty directories, ordinary files and metadata. The wrong disk is
# tiny and contains only the synthetic skeleton. Reading does not change mtime.
snapshot() {
  sudo bash -c 'cd /data && find . -xdev -printf "%p %y %m %U %G %s %T@ %l\n" && find . -xdev -type f -exec sha256sum -- {} +' \
    | LC_ALL=C sort | sha256sum | cut -f1 -d' '
}
refusal() {
  local reason=$1 before cursor
  before=$(snapshot)
  sudo systemctl daemon-reload
  cursor=$(sudo journalctl -b --no-pager -n1 --show-cursor | sed -n 's/^-- cursor: //p')
  [[ -n "$cursor" ]] || fail journal-cursor
  if sudo systemctl start "$unit" >/dev/null 2>&1; then fail unexpected-start; fi
  sudo journalctl --sync
  sudo journalctl --no-pager --after-cursor="$cursor" -o cat -u "$unit" | grep -Fx "FDE_MOUNT_REFUSED $reason" >/dev/null ||
    fail "missing-refusal-$reason"
  [[ $(systemctl show "$unit" -p MainPID --value) == 0 ]] || fail lingering-pid
  systemctl is-failed --quiet "$unit" || fail missing-failed-state
  # The CI-only namespace isolates the listener from the host. Check that the unit
  # has no processes left anywhere in its cgroup and its dedicated UID is idle.
  if [[ -e "/sys/fs/cgroup$service_group/cgroup.events" ]]; then
    grep -Fxq 'populated 0' "/sys/fs/cgroup$service_group/cgroup.events" || fail lingering-service-process
  fi
  if pgrep -u fde >/dev/null; then fail lingering-account-process; fi
  [[ "$before" == "$(snapshot)" ]] || fail "unexpected-write-$reason"
  printf '%s\n' "$before" >"$work/$reason.sha256"
  sudo systemctl reset-failed "$unit"
  echo "FDE_SYSTEMD_VM rejected-$reason no-process no-data-write"
}
if mountpoint -q /data; then fail hidden-mount; fi
[[ -z $(sudo find /data -mindepth 1 -print -quit) ]] || fail unexpected-system-disk-content
refusal missing
if mountpoint -q /data; then fail unexpected-remount; fi
sudo mount -o nodev,nosuid "$wrong_loop" /data
[[ $(findmnt -rn -M /data -o SOURCE) == "$wrong_loop" ]] || fail wrong-disk-setup
sudo install -d -m 0755 "$release" "$base/data"
sudo ln -s "$release" "$base/current"
sudo install -d -o fde -g fde -m 0700 "$base/data/db" "$base/data/project-files" "$base/data/tmp" "$base/logs"
printf 'wrong disk sentinel\n' | sudo tee "$base/data/db/sentinel" >/dev/null
refusal identity
sudo umount /data
sudo mount -o nodev,nosuid "$right_loop" /data
sudo systemctl daemon-reload
sudo systemctl start "$unit"
await_app
[[ "$app_pid" != "$second_pid" ]] || fail remount-same-pid
session_probe read
echo 'FDE_SYSTEMD_VM correct-remount authenticated-read'
remount_pid=$app_pid
sudo systemctl stop "$unit"

source "$GITHUB_WORKSPACE/scripts/ci/integration-release/systemd-vm/entry.sh"

python3 - "$output" "$work" "$first_pid" "$second_pid" "$remount_pid" <<'PY'
import json, os, pathlib, sys
out = pathlib.Path(sys.argv[1])
work = pathlib.Path(sys.argv[2])
checks = json.loads((out / "release-checksums.json").read_text())
assert checks["commit"] == os.environ["FDE_RELEASE_COMMIT"] and checks["sourceTree"] == os.environ["FDE_SOURCE_TREE"]
report = {key: checks[key] for key in ("commit", "sourceTree", "archiveSha256")}
report.update(status="passed", vm="github-hosted Ubuntu 24.04", unit="fde-integration.service",
              mainPids=dict(zip(("initial", "restart", "remount"), map(int, sys.argv[3:]))),
              unchangedDirectorySha256={reason: (work / (reason + ".sha256")).read_text().strip()
                                        for reason in ("missing", "identity")},
              cases=["authorized-mount-create", "restart-fresh-login-read", "missing-mount-no-write",
                     "wrong-filesystem-no-write", "correct-remount-fresh-login-read"])
with (out / "systemd-vm-report.json").open("x") as stream:
    json.dump(report, stream)
print("FDE_SYSTEMD_VM_PASS " + json.dumps(report))
PY
