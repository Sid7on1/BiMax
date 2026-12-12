#!/usr/bin/env bash
# The runnable local candidate uses the local identity with hardened runtime disabled.
# Stable release signing and notarization are handled by the same staging entry point.
set -euo pipefail
exec node "$(dirname "$0")/mac-build.mjs" local "${1:-arm64}" "${@:2}"
