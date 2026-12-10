#!/bin/bash
# Guards the property that bit us: replacing a *running* .app must not corrupt
# it. A plain `cp -R` over a live bundle returns success while leaving stale
# pages in the new executable, so the installer has to quit it first.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="${REPO}/target/release/bundle/macos/Sluice.app"
INSTALLER="${REPO}/scripts/install.sh"
fail=0

check() {
  if eval "$2"; then
    echo "PASS  $1"
  else
    echo "FAIL  $1"
    fail=1
  fi
}

check "installer exists and is executable" "[[ -x '${INSTALLER}' ]]"

# The regression itself: quit the running copy before touching the bundle.
check "installer quits a running app first" \
  "grep -q 'to quit' '${INSTALLER}' && grep -q 'pkill' '${INSTALLER}'"

# Replacing in place is what corrupts a live bundle; stage and swap instead.
check "installer stages then swaps" \
  "grep -q 'STAGING=' '${INSTALLER}' && grep -q 'mv' '${INSTALLER}'"

check "installer verifies the signature afterwards" \
  "grep -q 'codesign -v' '${INSTALLER}'"

if [[ ! -d "${SRC}" ]]; then
  echo "SKIP  built bundle not present (run npx tauri build)"
  exit "${fail}"
fi

check "built bundle passes code signature" "codesign -v '${SRC}' >/dev/null 2>&1"
check "built bundle carries icon.icns" "[[ -f '${SRC}/Contents/Resources/icon.icns' ]]"

exit "${fail}"
