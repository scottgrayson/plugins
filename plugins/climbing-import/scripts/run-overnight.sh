#!/usr/bin/env bash
# Overnight scripted run. Invoked by launchd AFTER owner installs (not in this PR).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${CLIMBING_IMPORT_CONFIG:-$HOME/.config/climbing-import}"
PLACES="${CONFIG_DIR}/places.json"
STATE="${CONFIG_DIR}/state.json"
CSV="${CLIMBING_IMPORT_CONDITIONS_CSV:-$CONFIG_DIR/conditions.csv}"
REVIEW="${CONFIG_DIR}/review-queue.json"
META="${CONFIG_DIR}/metadata-latest.json"
LOG_DIR="${HOME}/Library/Logs/climbing-import"
mkdir -p "$CONFIG_DIR" "$LOG_DIR"

if [[ ! -f "$PLACES" ]]; then
  echo "missing places config: $PLACES (copy examples/places.example.json and edit)" >&2
  exit 1
fi

# Metadata only — never osxphotos export --download-missing.
if command -v osxphotos >/dev/null 2>&1; then
  osxphotos query --json >"$META"
else
  echo "osxphotos not on PATH; expected metadata at $META" >&2
  [[ -f "$META" ]] || exit 1
fi

FETCH_BACKEND="${CLIMBING_IMPORT_FETCH:-photokit}"

"$ROOT/bin/climbing-import" run \
  --metadata "$META" \
  --places "$PLACES" \
  --state "$STATE" \
  --conditions-csv "$CSV" \
  --review-queue "$REVIEW" \
  --fetch "$FETCH_BACKEND"

echo "scripted run complete; agentic follow-up (meter digits / notes / review Q&A) is separate — see skills/climbing-import/SKILL.md"
