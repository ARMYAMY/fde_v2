#!/usr/bin/env bash
set -euo pipefail
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64
vm=$(mktemp -d "${RUNNER_TEMP}/fde-systemd-XXXXXX")
mkdir "$vm/payload" "$vm/seed"
docker cp fde-checks:/vm-fixture/. "$vm/payload/"
docker cp -L fde-checks:/usr/local/bin/node "$vm/payload/node"
docker cp fde-checks:/usr/local/bin/caddy "$vm/payload/caddy"
cp tests/systemd-guest.py "$vm/payload/"
if [ "${FDE_VM_ROLLBACK_ONLY:-0}" = 1 ]; then touch "$vm/payload/rollback-only"; fi
sudo apt-get -qq update
sudo apt-get -qq install -y --no-install-recommends qemu-system-x86 qemu-utils genisoimage ovmf
cd "$vm"
url=https://cloud-images.ubuntu.com/minimal/releases/jammy/release-20261107/ubuntu-22.04-minimal-cloudimg-amd64.img
curl -fsSL --retry 3 "$url" -o guest.img
echo '7ccdeb8161d7993be8c10ba8ab234cb329b947ac59f2882a8a4eccc781a2710c  guest.img' | sha256sum -c -
qemu-img resize guest.img 5G
genisoimage -quiet -R -J -V FDEPAYLOAD -o payload.iso payload
cat >seed/user-data <<'EOF'
#cloud-config
runcmd:
  - [mkdir, -p, /mnt/fde-fixture]
  - [mount, -o, ro, /dev/disk/by-label/FDEPAYLOAD, /mnt/fde-fixture]
  - [bash, -c, 'if ! test -e /var/lib/fde-ci-installed; then python3 /mnt/fde-fixture/systemd-guest.py install >/dev/ttyS0 2>&1 && touch /var/lib/fde-ci-installed && echo FDE_VM_SETUP_OK >/dev/ttyS0; systemctl poweroff --no-block; fi']
EOF
echo 'instance-id: fde-isolated-systemd' >seed/meta-data
echo 'version: 2
ethernets: {}' >seed/network-config
genisoimage -quiet -J -R -V cidata -o seed.iso seed
cp /usr/share/OVMF/OVMF_VARS_4M.fd vars.fd
boot() {
  local accel=tcg
  if [ -c /dev/kvm ] && sudo setfacl -m "u:$(id -un):rw" /dev/kvm; then accel=kvm:tcg; fi
  timeout 420s qemu-system-x86_64 -machine "accel=$accel" -m 1500 -smp 2 -nic none -no-reboot -display none -serial stdio -serial "file:$1.test" \
    -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
    -drive if=pflash,format=raw,file=vars.fd -drive file=guest.img,if=virtio,format=qcow2 \
    -drive file=seed.iso,media=cdrom,readonly=on -drive file=payload.iso,media=cdrom,readonly=on >"$1" 2>&1 || { cat "$1.test"; tail -80 "$1"; return 1; }
}
boot first.log
grep -a '^FDE_VM_SETUP_OK' first.log || { tail -80 first.log; exit 1; }
boot second.log
cat second.log.test
grep -aq '^FDE_ROLLBACK_READY' second.log.test || { tail -100 second.log; exit 1; }
boot third.log
cat third.log.test
grep -aq '^FDE_ROLLBACK_BOOT_PASS' third.log.test || { tail -100 third.log; exit 1; }
