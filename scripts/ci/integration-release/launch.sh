#!/bin/sh
set -eu
# Resolve the physical release once. Persisted data/config must be external.
release=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
: "${DATABASE_PATH:?Explicit absolute DATABASE_PATH required}"
: "${PROJECT_FILE_ROOT:?Explicit absolute PROJECT_FILE_ROOT required}"
: "${TMPDIR:?Explicit writable TMPDIR required}"
: "${DOTENV_CONFIG_PATH:?Explicit external DOTENV_CONFIG_PATH required}"
for target in "$DATABASE_PATH" "$PROJECT_FILE_ROOT" "$TMPDIR" "$DOTENV_CONFIG_PATH"; do
  case "$target" in /*) ;; *) echo 'Runtime paths must be absolute' >&2; exit 2;; esac
  case "$target" in "$release"|"$release"/*) echo 'Runtime writes/config must be outside the release' >&2; exit 2;; esac
done
"$release/runtime/node" "$release/tools/verify.mjs"
export NODE_ENV=production FDE_BIND_HOST="${FDE_BIND_HOST:-127.0.0.1}" PORT="${PORT:-18080}"
export PROJECT_DOCUMENT_PARSER_PATH="$release/app/document-parser-child.js"
# Conservative integration defaults. dotenv cannot override these explicit values.
export VISIT_AI_ANALYSIS_ENABLED="${VISIT_AI_ANALYSIS_ENABLED:-false}"
export FEATURE_PROJECT_MEMORY_WORKER="${FEATURE_PROJECT_MEMORY_WORKER:-false}"
export FEATURE_PROJECT_MEMORY_AI="${FEATURE_PROJECT_MEMORY_AI:-false}"
export FEATURE_PROJECT_AI_ORGANIZER="${FEATURE_PROJECT_AI_ORGANIZER:-false}"
export FEATURE_PROJECT_GITHUB_SYNC="${FEATURE_PROJECT_GITHUB_SYNC:-false}"
export FEATURE_OPENJIUWEN_KB_SYNC="${FEATURE_OPENJIUWEN_KB_SYNC:-false}"
export FEATURE_OPENJIUWEN_MEMORY_AUTO="${FEATURE_OPENJIUWEN_MEMORY_AUTO:-false}"
cd "$TMPDIR"
exec "$release/runtime/node" "$release/app/boot.js"
