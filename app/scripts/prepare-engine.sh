#!/usr/bin/env bash
# Build the engine Bimax ships: the entry bundle and its lazy compiler, written to app/engine/,
# which electron-builder copies into <resources>/engine/ (see electron-builder.yml extraResources).
#
# This replaces downloading a pinned `bun --compile` binary from a GitHub release. That pipeline
# belonged to the era when the engine was a separately published product with its own version; the
# terminal product is gone, the release it pinned (v1.1.0) was never actually published, and the
# app's engine is now simply the app's own source. app/engine.lock.json and
# scripts/resolve-engine-artifact.mjs are in ~/Developer/bimax-archive.
#
# Measured, on this source, 2026-09-18:
#   bun --compile binary        79 MB   (ships a whole bun runtime with it)
#   raw production node_modules 291 MB  (326 packages, hoisted and deduplicated)
#   this bundle                 23 MB   in 0.32s
#
# The output is plain JavaScript for Node, so it is ARCHITECTURE-INDEPENDENT: one artifact serves
# darwin-arm64 and darwin-x64 alike. The target argument is still accepted so the dist:* scripts do
# not have to change, and is deliberately ignored.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$(cd .. && pwd)"

target="${1:-}"
if [ -n "$target" ]; then
  case "$target" in
    darwin-arm64|darwin-x64) echo "note: '$target' ignored — the engine bundle is architecture-independent" ;;
    *) echo "error: target must be darwin-arm64 or darwin-x64" >&2; exit 1 ;;
  esac
fi

command -v bun >/dev/null 2>&1 || {
  echo "error: bun is required to build the engine bundle (https://bun.sh)" >&2
  exit 1
}

# Why bun and not the bundler electron-vite already runs: the engine loads 79 modules through a bare
# CJS require('./relative/path') for laziness and to break import cycles, and rollup leaves `require`
# untouched in an ESM source — ~30 of those specifiers survive unrewritten and resolve against the
# chunk directory at runtime. bun's bundler resolves them. See app/electron.vite.config.ts.
out="$(pwd)/engine"
rm -rf "$out"
mkdir -p "$out"
# Keep the folder shim first and the engine's cyclic graph together. Only
# standalone, already lazy features get separate entries. No project imports.
(
  cd "$repo"
  bun build src/index.ts src/engine/project.service.worker.ts --root src --target=node --external typescript \
    --external '../../documents/*.writer' --external '*transport.sdk' --outdir "$out"
  bun build src/documents/*.writer.ts --root src/documents --target=node --outdir "$out"
  bun build src/mcp/transport.sdk.ts --target=node --format=cjs --outfile "$out/transport.sdk.cjs"
)
# Avoid detecting and reparsing the large engine as ESM on each worker boot.
printf '%s\n' '{"type":"module"}' > "$out/package.json"
mv "$out/engine/project.service.worker.js" "$out/project.service.worker.js"
rmdir "$out/engine"

[ -f "$out/index.js" ] || { echo "error: engine bundle missing at $out/index.js" >&2; exit 1; }
node scripts/relocate-engine-paths.mjs "$out" "$repo"
node scripts/verify-engine-modules.mjs "$out"

# The bundled OCR backend resolves its local Vision source relative to
# src/documents inside the packaged engine.
mkdir -p "$out/src/documents/native"
cp "$repo/src/documents/native/ocr.swift" "$out/src/documents/native/ocr.swift"

# The on-device reranker's model and runtime (record 61), only when asked for: BIMAX_LOCAL_RERANK=1. The engine itself
# is never downloaded; the model is data, pulled in by its own script at a pinned revision and checked by SHA-256.
if [ "${BIMAX_LOCAL_RERANK:-0}" = "1" ]; then
  bash "$(pwd)/scripts/stage-local-rerank.sh" "$out/models/rerank" "$repo"
fi

echo "engine bundle: $(du -sh "$out" | cut -f1) at $out"
