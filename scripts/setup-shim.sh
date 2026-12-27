#!/usr/bin/env bash
set -euo pipefail

# Build the local macOS CoreFoundation CFRunLoop shim for WorkBuddy CN's native turing_sdk.node.
# No proprietary binaries are bundled; this script symlinks your locally installed WorkBuddy.app.

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: this shim is only needed on macOS (Darwin)." >&2
  exit 1
fi

APP_PATH="${WORKBUDDY_APP_PATH:-/Applications/WorkBuddy.app}"
SDK_RELEASE_DIR="$APP_PATH/Contents/Resources/app.asar.unpacked/native/turing-sdk/build/Release"
SHIM_DIR="${WORKBUDDY_TURING_SHIM_DIR:-$HOME/.local/share/magpie-workbuddy-turing-shim}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ ! -f "$SDK_RELEASE_DIR/turing_sdk.node" ]]; then
  echo "error: WorkBuddy CN native SDK not found at:" >&2
  echo "  $SDK_RELEASE_DIR/turing_sdk.node" >&2
  echo "Install domestic WorkBuddy.app (or set WORKBUDDY_APP_PATH) and retry." >&2
  exit 1
fi

if [[ -f "$SDK_RELEASE_DIR/turing-sdk-variant.json" ]]; then
  if ! /usr/bin/python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d.get("variant")=="domestic" else 1)' \
    "$SDK_RELEASE_DIR/turing-sdk-variant.json"; then
    echo "error: detected non-domestic WorkBuddy SDK variant; aborting (workbuddy-ai does not use this shim)." >&2
    exit 1
  fi
fi

if ! command -v clang >/dev/null 2>&1; then
  echo "error: clang is required. Run: xcode-select --install" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "error: node (>= 20) is required." >&2
  exit 1
fi

mkdir -p "$SHIM_DIR/build/Release"
cp "$REPO_ROOT/shim/cfpump.c" "$SHIM_DIR/cfpump.c"
cp "$REPO_ROOT/shim/index.cjs" "$SHIM_DIR/index.cjs"
cp "$REPO_ROOT/shim/package.json" "$SHIM_DIR/package.json"

ln -sfn "$SDK_RELEASE_DIR/turing_sdk.node" "$SHIM_DIR/build/Release/turing_sdk.node"
if [[ -f "$SDK_RELEASE_DIR/turing-sdk-variant.json" ]]; then
  ln -sfn "$SDK_RELEASE_DIR/turing-sdk-variant.json" "$SHIM_DIR/build/Release/turing-sdk-variant.json"
fi

ARCH="$(uname -m)"
echo "Compiling cfpump.node for $ARCH -> $SHIM_DIR/cfpump.node ..."
clang -arch "$ARCH" -bundle -undefined dynamic_lookup -O2 \
  -framework CoreFoundation \
  -o "$SHIM_DIR/cfpump.node" \
  "$SHIM_DIR/cfpump.c"

echo "OK: shim ready at $SHIM_DIR"
