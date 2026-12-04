#!/usr/bin/env bash
# Install helpers for climbing-import.
# HARD RULE for this PR: do NOT run this script on the owner's Mac yet.
# It is shipped for later, owner-approved Mac setup.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${CLIMBING_IMPORT_CONFIG:-$HOME/.config/climbing-import}"
LAUNCH_AGENTS="${HOME}/Library/LaunchAgents"
LABEL="com.scottgrayson.climbing-import"

usage() {
  cat <<EOF
Usage: scripts/install.sh [--config] [--plist] [--all]

  --config   Create ~/.config/climbing-import and copy example places.json if missing
  --plist    Render launchd plist with paths substituted and load it (macOS only)
  --all      Both

This script is intentionally NOT executed by CI or by the plugin authoring PR.
Owner must approve Mac installation steps later.
EOF
}

do_config=0
do_plist=0
for arg in "$@"; do
  case "$arg" in
    --config) do_config=1 ;;
    --plist) do_plist=1 ;;
    --all) do_config=1; do_plist=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown arg: $arg" >&2; usage; exit 2 ;;
  esac
done

if [[ $do_config -eq 0 && $do_plist -eq 0 ]]; then
  usage
  exit 2
fi

if [[ $do_config -eq 1 ]]; then
  mkdir -p "$CONFIG_DIR" "${HOME}/Library/Logs/climbing-import"
  if [[ ! -f "$CONFIG_DIR/places.json" ]]; then
    cp "$ROOT/examples/places.example.json" "$CONFIG_DIR/places.json"
    echo "wrote $CONFIG_DIR/places.json (edit with your clusters; example coords are fake)"
  else
    echo "keep existing $CONFIG_DIR/places.json"
  fi
  chmod +x "$ROOT/bin/climbing-import" "$ROOT/scripts/run-overnight.sh" || true
  (cd "$ROOT" && npm install --no-fund --no-audit && npm run build)
fi

if [[ $do_plist -eq 1 ]]; then
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "plist install requires macOS" >&2
    exit 1
  fi
  mkdir -p "$LAUNCH_AGENTS"
  rendered="$LAUNCH_AGENTS/${LABEL}.plist"
  sed \
    -e "s|__CLIMBING_IMPORT_ROOT__|${ROOT}|g" \
    -e "s|__HOME__|${HOME}|g" \
    "$ROOT/launchd/${LABEL}.plist" >"$rendered"
  launchctl unload "$rendered" 2>/dev/null || true
  launchctl load "$rendered"
  echo "loaded $rendered (runs ~02:15 local)"
  echo "NOTE: set PRACTICE_MCP_WRITE_KEY in the LaunchAgent environment yourself; never commit it."
fi
