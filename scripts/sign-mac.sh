#!/bin/bash
# ---------------------------------------------------------------------------
# Re-sign SnapSmart.app with a STABLE local identity.
#
# Why this exists: an unsigned (linker-signed) build gets a designated
# requirement of `cdhash H"..."`. That hash changes on every compile, so macOS
# treats each rebuild as a brand-new app and silently drops the screen-recording
# grant the user already gave. Signing with a certificate produces
#   identifier "com.snapsmart.app" and certificate root = H"..."
# which survives rebuilds, so the permission is asked for exactly once.
#
# Usage:  bash scripts/sign-mac.sh [path/to/SnapSmart.app]
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKSPACE="$(cd "$ROOT/.." && pwd)"

# Cargo can be pointed at several target dirs (CARGO_TARGET_DIR, the default
# src-tauri/target, or a workspace-level .target). A stale bundle left behind by
# an earlier session will happily hand you a build from days ago — and because
# copying refreshes mtime, mtime cannot tell them apart. So the order below is
# explicit: the project-local target dir wins, then src-tauri/target, then the
# workspace-level one. Pass a path as $1 to override.
newest_src_mtime() {
  find "$ROOT/src" "$ROOT/src-tauri/src" -type f \
    \( -name '*.rs' -o -name '*.ts' -o -name '*.tsx' -o -name '*.css' \) -print0 2>/dev/null \
    | xargs -0 stat -f '%m' 2>/dev/null | sort -n | tail -1
}

pick_app() {
  local cand
  for cand in \
    "$ROOT/.target/release/bundle/macos/SnapSmart.app" \
    "$ROOT/src-tauri/target/release/bundle/macos/SnapSmart.app" \
    "$WORKSPACE/.target/release/bundle/macos/SnapSmart.app"
  do
    if [ -d "$cand" ]; then printf '%s' "$cand"; return; fi
  done
}

if [ $# -ge 1 ]; then
  APP="$1"
else
  APP="$(pick_app)"
  if [ -z "$APP" ]; then
    echo "No SnapSmart.app found. Run 'npm run app:build' first." >&2
    exit 1
  fi
fi
echo "signing: $APP"

bin_mtime=$(stat -f %m "$APP/Contents/MacOS/snapsmart" 2>/dev/null || echo 0)
src_mtime=$(newest_src_mtime)
if [ -n "$src_mtime" ] && [ "$bin_mtime" -lt "$src_mtime" ]; then
  echo "WARNING: this bundle is older than the sources — run 'npm run app:build'." >&2
fi

IDENTITY="SnapSmart Local Signing"
KEYCHAIN="$HOME/Library/Keychains/ss.keychain-db"
KEYCHAIN_PASS="snapsmart"
SIGNING_DIR="$WORKSPACE/.signing"

# --- 1. create the self-signed code-signing certificate on first run ---------
if [ ! -f "$SIGNING_DIR/cert.pem" ]; then
  mkdir -p "$SIGNING_DIR"
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$SIGNING_DIR/key.pem" -out "$SIGNING_DIR/cert.pem" -days 3650 \
    -subj "/CN=$IDENTITY/O=SnapSmart/C=CN" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=critical,codeSigning" \
    -addext "basicConstraints=critical,CA:false"
  openssl pkcs12 -export -inkey "$SIGNING_DIR/key.pem" -in "$SIGNING_DIR/cert.pem" \
    -out "$SIGNING_DIR/cert.p12" -passout "pass:$KEYCHAIN_PASS" -name "$IDENTITY"
fi

# --- 2. make sure the keychain exists and is unlocked ------------------------
if [ ! -f "$KEYCHAIN" ]; then
  security create-keychain -p "$KEYCHAIN_PASS" ss.keychain
  security import "$SIGNING_DIR/cert.p12" -k "$KEYCHAIN" -P "$KEYCHAIN_PASS" \
    -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: \
    -s -k "$KEYCHAIN_PASS" "$KEYCHAIN" >/dev/null
  security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" \
    "$SIGNING_DIR/cert.pem"
fi
security unlock-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN"

# codesign only searches the keychain search list, so add ours temporarily.
ORIGINAL_LIST=$(security list-keychains -d user | tr -d '"' | tr -s ' \n' ' ' | sed 's/^ *//;s/ *$//')
security list-keychains -d user -s "$KEYCHAIN" $ORIGINAL_LIST

# --- 3. sign ---------------------------------------------------------------
codesign --force --deep --sign "$IDENTITY" \
  --identifier "com.snapsmart.app" \
  --entitlements "$ROOT/src-tauri/entitlements.plist" \
  --options runtime \
  "$APP"

# --- 4. restore the search list so we do not pollute the user's keychain UI --
security list-keychains -d user -s $ORIGINAL_LIST

xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true

echo "--- signature ---"
codesign -dv "$APP" 2>&1 | grep -E "Identifier|Authority"
codesign -d -r- "$APP" 2>&1 | tail -1
codesign --verify --deep --strict "$APP" && echo "verify OK"
