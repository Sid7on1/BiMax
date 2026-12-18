#!/bin/bash
# Usage: bash benchmarks/context/compare-local.sh BASELINE_ROOT CANDIDATE_ROOT NEW_DIRECTORY [--improve-retrieval]
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
base=$(cd "$1" && pwd)
candidate=$(cd "$2" && pwd)
mkdir "$3"
p=$(cd "$3" && pwd)
export TMPDIR="${TMPDIR:-/tmp}"
node benchmarks/autonomy/package-repairs.cjs "$p/suite" > "$p/fixtures.log"
for arm in base candidate; do
  src=$base
  if [[ $arm = candidate ]]; then src=$candidate; fi
  engine="$p/$arm"
  mkdir -p "$engine/benchmarks/autonomy" "$engine/benchmarks/context" "$p/$arm-profile"
  cp -R "$src/src" "$src/tsconfig.json" "$src/package.json" "$engine/"
  ln -s "$root/node_modules" "$engine/node_modules"
  cp benchmarks/autonomy/run.ts "$engine/benchmarks/autonomy/"
  cp benchmarks/context/{run,cases,graders}.ts "$engine/benchmarks/context/"
  cp -R "$p/suite" "$p/$arm-tasks"
  (
    cd "$p/$arm-tasks"
    env -i PATH="$PATH" HOME="$p/$arm-profile" TMPDIR="$TMPDIR" LANG=en_US.UTF-8 \
      BIMAX_STATE_DIR="$p/$arm-profile/state" BIMAX_BREAKGLASS_DIR="$p/$arm-profile/bg" \
      "$engine/node_modules/.bin/tsx" "$engine/benchmarks/autonomy/run.ts" --suite
  ) > "$p/$arm-log" 2>&1
  (cd "$engine" && BIMAX_CONTEXT_BENCH_OUT="$p/$arm-context" bun benchmarks/context/run.ts) > "$p/$arm-context.log" 2>&1
  node benchmarks/context/retrieval.cjs "$engine" "$p/base" "$p/$arm-retrieval.json" > "$p/$arm-retrieval.log"
done
for arm in base candidate; do
  out=control
  if [[ $arm = candidate ]]; then out=ab; fi
  env -i PATH="$PATH" TMPDIR="$TMPDIR" HOME="$p/$arm-profile" node benchmarks/context/paired-history.cjs \
    "$p/base" "$p/$arm" "$p/suite" "$p/$out.json"
done
node benchmarks/context/compare.cjs "$p" "$p/summary.json" "${4:-}"
echo "Verified $p/summary.json"
