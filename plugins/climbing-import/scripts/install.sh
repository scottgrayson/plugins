#!/usr/bin/env bash
# Install helpers for climbing-import (practice + guide jobs).
# HARD RULE for this PR: do NOT run this script on the owner's Mac yet.
# It is shipped for later, owner-approved Mac setup.
#
# Typical order:
#   bash scripts/install.sh --config
#   bash scripts/install.sh --practice
#   bash scripts/install.sh --guide
#   # or: bash scripts/install.sh --all
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${CLIMBING_IMPORT_CONFIG:-$HOME/.config/climbing-import}"
LAUNCH_AGENTS="${HOME}/Library/LaunchAgents"
LABEL_PRACTICE="com.scottgrayson.climbing-import-practice"
LABEL_GUIDE="com.scottgrayson.climbing-import-guide"
HELPER_SRC="$ROOT/helpers/photokit-fetch.swift"
HELPER_BIN="$ROOT/helpers/photokit-fetch"
OCR_SRC="$ROOT/helpers/ocr-vision.swift"
OCR_BIN="$ROOT/helpers/ocr-vision"

usage() {
  cat <<EOF
Usage: scripts/install.sh [--config] [--practice] [--guide] [--all]

  --config     Create ~/.config/climbing-import, copy example places/config if missing,
               compile photokit-fetch, and run a first foreground Photos grant prompt
  --practice   Render + load Practice launchd plist (03:00 StartCalendarInterval)
  --guide      Render + load Guide launchd plist (03:15 StartCalendarInterval)
  --all        --config then --practice then --guide

This script is intentionally NOT executed by CI or by the plugin authoring PR.
Owner must approve Mac installation steps later.
EOF
}

do_config=0
do_practice=0
do_guide=0
for arg in "$@"; do
  case "$arg" in
    --config) do_config=1 ;;
    --practice) do_practice=1 ;;
    --guide) do_guide=1 ;;
    --all) do_config=1; do_practice=1; do_guide=1 ;;
    --plist)
      echo "deprecated: use --practice and/or --guide (or --all)" >&2
      do_practice=1
      do_guide=1
      ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown arg: $arg" >&2; usage; exit 2 ;;
  esac
done

if [[ $do_config -eq 0 && $do_practice -eq 0 && $do_guide -eq 0 ]]; then
  usage
  exit 2
fi

compile_helpers() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "skip photokit/ocr-vision compile (not macOS)"
    return 0
  fi
  if ! command -v swiftc >/dev/null 2>&1; then
    echo "swiftc not found; install Xcode CLT before compiling helpers" >&2
    return 1
  fi
  echo "compiling $HELPER_BIN"
  swiftc -O -o "$HELPER_BIN" "$HELPER_SRC"
  chmod +x "$HELPER_BIN"
  echo "compiling $OCR_BIN"
  swiftc -O -o "$OCR_BIN" "$OCR_SRC"
  chmod +x "$OCR_BIN"
}

# Photos permission is attributed to the responsible process.
# Terminal + temporary LaunchAgent while logged in: photokit-fetch exit 0 (tested).
# Overnight sleep/lock at 03:00 StartCalendarInterval remains unproven.
# This foreground probe still attempts a binary-level TCC prompt (may exit 4 for
# the all-zero UUID after the prompt — that is expected).
grant_photos_foreground() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    return 0
  fi
  if [[ ! -x "$HELPER_BIN" ]]; then
    echo "missing compiled helper at $HELPER_BIN" >&2
    return 1
  fi
  local probe_out="$CONFIG_DIR/.photos-grant-probe.jpg"
  echo "Foreground Photos grant: approve Photos access for photokit-fetch if prompted."
  echo "Note: LaunchAgent Photos access while logged in was tested OK; sleep/lock at 03:00 still unproven — see README."
  set +e
  "$HELPER_BIN" --uuid "00000000-0000-0000-0000-000000000000" --out "$probe_out" --mode image --max 1000
  local rc=$?
  set -e
  rm -f "$probe_out"
  case "$rc" in
    0|3|4) echo "Photos grant probe finished (exit $rc; exit 4 = asset not found after prompt is OK)" ;;
    *) echo "Photos grant probe exit $rc (continue if you already granted access)" >&2 ;;
  esac
}

load_plist() {
  local label="$1"
  local template="$ROOT/launchd/${label}.plist"
  local rendered="$LAUNCH_AGENTS/${label}.plist"
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "plist install requires macOS ($label)" >&2
    exit 1
  fi
  if [[ ! -x "$HELPER_BIN" ]]; then
    echo "compile the PhotoKit helper first: scripts/install.sh --config" >&2
    exit 1
  fi
  mkdir -p "$LAUNCH_AGENTS"
  sed \
    -e "s|__CLIMBING_IMPORT_ROOT__|${ROOT}|g" \
    -e "s|__HOME__|${HOME}|g" \
    "$template" >"$rendered"
  launchctl unload "$rendered" 2>/dev/null || true
  launchctl load "$rendered"
  echo "loaded $rendered — UNTESTED overnight path"
}

if [[ $do_config -eq 1 ]]; then
  mkdir -p "$CONFIG_DIR" "${HOME}/Library/Logs/climbing-import"
  if [[ ! -f "$CONFIG_DIR/places.json" ]]; then
    cp "$ROOT/examples/places.example.json" "$CONFIG_DIR/places.json"
    echo "wrote $CONFIG_DIR/places.json (edit with your clusters; example coords are fake)"
  else
    echo "keep existing $CONFIG_DIR/places.json"
  fi
  if [[ ! -f "$CONFIG_DIR/config.json" ]]; then
    cp "$ROOT/examples/config.example.json" "$CONFIG_DIR/config.json"
    echo "wrote $CONFIG_DIR/config.json (confirm practice/guide excluded_albums, esp. Projects)"
  else
    echo "keep existing $CONFIG_DIR/config.json"
  fi
  chmod +x "$ROOT/bin/climbing-import" "$ROOT/scripts/run-overnight.sh" || true
  (cd "$ROOT" && npm install --no-fund --no-audit && npm run build)
  compile_helpers
  grant_photos_foreground
  echo "Store Infisical Keychain items (service climbing-import): INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET"
  echo "practice-import pulls PRACTICE_MCP_WRITE_KEY from Infisical — do not put it in the plist."
  echo "OCR pre-filter: $OCR_BIN (CLIMBING_IMPORT_OCR_BIN); meter only if OCR finds % or degree marks."
fi

if [[ $do_practice -eq 1 ]]; then
  load_plist "$LABEL_PRACTICE"
  echo "Practice job: StartCalendarInterval 03:00 local; fires on wake"
fi

if [[ $do_guide -eq 1 ]]; then
  load_plist "$LABEL_GUIDE"
  echo "Guide job: StartCalendarInterval 03:15 local; fires on wake"
fi
