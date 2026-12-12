#!/usr/bin/env bash
set -euo pipefail
exec node "$(dirname "$0")/mac-build.mjs" stable "$@"
