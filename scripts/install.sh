#!/bin/bash
# Install or update Sluice in /Applications.
#
# A running .app cannot be replaced safely on macOS: `cp -R` returns success
# while leaving the new bundle holding stale pages from the old executable,
# which surfaces as "install succeeded but the app won't open". So this script
# does what a real installer does — quit the running copy first, then replace.

set -euo pipefail

APP_NAME="Sluice"
DEST="/Applications/${APP_NAME}.app"
BUNDLE_ID="com.longpp.sluice"

usage() {
  cat <<EOF
用法: $0 [源路径]

  源路径   Sluice.app 的位置。默认使用本仓库构建产物：
          target/release/bundle/macos/Sluice.app
          也可以直接传挂载 DMG 里的 /Volumes/Sluice/Sluice.app

会先结束正在运行的 ${APP_NAME}，再把新版本放进 ${DEST}。
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="${1:-${REPO_ROOT}/target/release/bundle/macos/${APP_NAME}.app}"

if [[ ! -d "${SOURCE}" ]]; then
  echo "找不到 ${SOURCE}" >&2
  echo "先运行: npx tauri build" >&2
  exit 1
fi

echo "==> 准备安装 ${APP_NAME}"

# --- 1. Ask the running copy to quit, then insist -------------------------
if pgrep -f "${DEST}/Contents/MacOS/" >/dev/null 2>&1; then
  echo "==> 正在退出运行中的 ${APP_NAME}…"

  # A graceful quit matters: the proxy stops and the LaunchAgent state settles
  # before the bundle disappears from under it.
  osascript -e "tell application \"${APP_NAME}\" to quit" >/dev/null 2>&1 || true

  for _ in $(seq 1 40); do
    pgrep -f "${DEST}/Contents/MacOS/" >/dev/null 2>&1 || break
    sleep 0.1
  done

  if pgrep -f "${DEST}/Contents/MacOS/" >/dev/null 2>&1; then
    echo "==> 仍在运行，强制结束"
    pkill -f "${DEST}/Contents/MacOS/" || true
    for _ in $(seq 1 30); do
      pgrep -f "${DEST}/Contents/MacOS/" >/dev/null 2>&1 || break
      sleep 0.1
    done
  fi

  if pgrep -f "${DEST}/Contents/MacOS/" >/dev/null 2>&1; then
    echo "无法结束 ${APP_NAME}，安装中止。" >&2
    exit 1
  fi
fi

# --- 2. Keep the previous build, in case the new one disappoints ----------
if [[ -d "${DEST}" ]]; then
  BACKUP="${HOME}/Library/Application Support/${APP_NAME}/previous.app"
  rm -rf "${BACKUP}"
  mkdir -p "$(dirname "${BACKUP}")"
  cp -R "${DEST}" "${BACKUP}"
  echo "==> 已保留上一版本：${BACKUP}"
fi

# --- 3. Replace atomically, then prove it is intact -----------------------
STAGING="${DEST}.installing"
rm -rf "${STAGING}"
cp -R "${SOURCE}" "${STAGING}"
rm -rf "${DEST}"
mv "${STAGING}" "${DEST}"

# Strip the quarantine bit so Gatekeeper does not re-ask on every launch.
xattr -dr com.apple.quarantine "${DEST}" 2>/dev/null || true

if ! codesign -v "${DEST}" >/dev/null 2>&1; then
  echo "签名校验失败，安装可能不完整。" >&2
  exit 1
fi

# --- 4. Refresh the LaunchAgent so it points at the new binary -------------
PLIST="${HOME}/Library/LaunchAgents/${BUNDLE_ID}.plist"
if [[ -f "${PLIST}" ]]; then
  launchctl unload "${PLIST}" >/dev/null 2>&1 || true
  launchctl load "${PLIST}" >/dev/null 2>&1 || true
  echo "==> 已刷新开机自启"
fi

echo "==> 已安装到 ${DEST}"

# --- 5. Relaunch, so the user sees the new version rather than an empty Dock
if [[ "${SLUICE_NO_LAUNCH:-0}" != "1" ]]; then
  open "${DEST}"
  echo "==> 已启动 ${APP_NAME}"
fi
