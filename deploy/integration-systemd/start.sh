#!/bin/bash
set -euo pipefail

refuse_mount() {
  printf 'FDE_MOUNT_REFUSED %s\n' "$1" >&2
  exit 78
}

# Use the mount point itself: looking up the filesystem containing /data
# would also succeed when /data is an ordinary directory on the root disk.
mount_info=$(findmnt --raw --noheadings --mountpoint /data --output FSTYPE,FSROOT,MAJ:MIN) || refuse_mount missing
[[ ! -L /data && "$mount_info" != *$'\n'* ]] || refuse_mount identity
read -r fs_type fs_root mount_device <<< "$mount_info"
[[ "$fs_type" == ext4 && "$fs_root" == / ]] || refuse_mount identity

uuid_file=/etc/fde/integration-data.uuid
for trusted_path in /etc/fde "$uuid_file"; do
  [[ ! -L "$trusted_path" && $(stat -c %u -- "$trusted_path") == 0 ]] || refuse_mount configuration
  mode=$(stat -c %a -- "$trusted_path")
  (( (8#$mode & 8#022) == 0 )) || refuse_mount configuration
done
[[ -f "$uuid_file" && -r "$uuid_file" ]] || refuse_mount configuration
uuid=$(<"$uuid_file")
[[ "$uuid" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || refuse_mount configuration
device=/dev/disk/by-uuid/$uuid
[[ -b "$device" && $(stat -Lc '%Hr:%Lr' -- "$device") == "$mount_device" ]] || refuse_mount identity

case "${1:-}" in
  check-mount) exit 0 ;;
  start) ;;
  *) exit 64 ;;
esac

environment=/data/fde/environments/integration
# Pin the physical release before touching the database; subsequent current
# switches cannot change the launcher or parser used by this process.
[[ -L "$environment/current" ]]
release=$(realpath -e -- "$environment/current")
[[ "$release" =~ ^/data/fde/releases/([0-9a-f]{40})/[0-9]+-[0-9]+$ ]] || { echo 'FDE_RELEASE_REFUSED path' >&2; exit 78; }
export FDE_EXPECT_COMMIT="${BASH_REMATCH[1]}"

for directory in data/db data/project-files data/tmp logs; do
  path="$environment/$directory"
  [[ -d "$path" && -w "$path" && $(realpath -e -- "$path") == "$path" ]] || { echo 'FDE_STORAGE_REFUSED directory' >&2; exit 78; }
done
export DATABASE_PATH="$environment/data/db/fde_training.db" PROJECT_FILE_ROOT="$environment/data/project-files"
export TMPDIR="$environment/data/tmp" HOME="$environment/data/tmp" XDG_CACHE_HOME="$environment/data/tmp/cache"
export DOTENV_CONFIG_PATH="$environment/.env"
[[ -f "$DOTENV_CONFIG_PATH" && -r "$DOTENV_CONFIG_PATH" && $(realpath -e -- "$DOTENV_CONFIG_PATH") == "$DOTENV_CONFIG_PATH" ]] || { echo 'FDE_CONFIG_REFUSED file' >&2; exit 78; }
export PORT=18080 FDE_BIND_HOST=127.0.0.1

# Initialization is a separate, explicit operation. A missing or incompatible
# database must not be silently created by the application during startup.
"$release/runtime/node" "$release/tools/bootstrap/cli.mjs" verify
exec "$release/bin/fde"
