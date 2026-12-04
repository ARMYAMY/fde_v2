#!/bin/bash
# Install this wrapper and release.py together in root-owned /usr/local/libexec.
set -euo pipefail
exec /usr/bin/python3 /usr/local/libexec/fde-integration-release.py "$@"
