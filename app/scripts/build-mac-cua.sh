#!/usr/bin/env bash
# Build the narrow Accessibility-only Calculator helper for the same architecture as the app.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname)" != Darwin ]; then
  echo "Calculator helper: skipped (macOS only)"
  exit 0
fi
arch="${1:-$(uname -m)}"
case "$arch" in arm64|x86_64) ;; *) echo "Calculator helper: invalid architecture: $arch" >&2; exit 1 ;; esac
mkdir -p mac-cua
tmp="$(mktemp -d mac-cua/.build-XXXXXX)"
trap 'rm -rf -- "$tmp"' EXIT
compile() {
  xcrun swiftc -O -swift-version 5 -parse-as-library -target "$arch-apple-macos13.0" \
    native/mac-cua/main.swift -o "$tmp/bimax-mac-cua"
}
if ! compile; then
  # Match the local voice helper when full Xcode is installed but cannot run.
  test -x /Library/Developer/CommandLineTools/usr/bin/swiftc
  DEVELOPER_DIR=/Library/Developer/CommandLineTools compile
fi
mv "$tmp/bimax-mac-cua" mac-cua/bimax-mac-cua
echo "Calculator helper → mac-cua/bimax-mac-cua ($arch)"
