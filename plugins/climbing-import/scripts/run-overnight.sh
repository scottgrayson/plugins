#!/usr/bin/env bash
# Overnight scripted run. Invoked by launchd AFTER owner installs (not in this PR).
# - StartCalendarInterval (e.g. 03:00): missed runs while asleep fire on wake.
# - Lock file: overlapping runs exit cleanly.
# - Keychain Infisical creds: injected into practice-import child env only (never logged).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${CLIMBING_IMPORT_CONFIG:-$HOME/.config/climbing-import}"
PLACES="${CONFIG_DIR}/places.json"
STATE="${CONFIG_DIR}/state.json"
CSV="${CLIMBING_IMPORT_CONDITIONS_CSV:-$CONFIG_DIR/conditions.csv}"
REVIEW="${CONFIG_DIR}/review-queue.json"
META="${CONFIG_DIR}/metadata-latest.json"
LOCK_DIR="${CLIMBING_IMPORT_LOCK_DIR:-$CONFIG_DIR/run.lock}"
LOG_DIR="${HOME}/Library/Logs/climbing-import"
KEYCHAIN_SERVICE="${CLIMBING_IMPORT_KEYCHAIN_SERVICE:-climbing-import}"
PRACTICE_BIN="${CLIMBING_IMPORT_PRACTICE_BIN:-$HOME/.local/share/climbing-import/practice-app/tools/practice-import/bin/practice-import}"
# Optional: prepend a Node bin dir (e.g. ~/.nvm/versions/node/v23.11.0/bin) when Homebrew node is broken.
NODE_BIN_DIR="${CLIMBING_IMPORT_NODE_BIN:-}"

mkdir -p "$CONFIG_DIR" "$LOG_DIR"

# --- exclusive lock (mkdir atomic); overlapping runs exit 0 cleanly ---
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  if [[ -f "$LOCK_DIR/pid" ]]; then
    holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then
      echo "climbing-import: another run holds $LOCK_DIR (pid $holder); exiting"
      exit 0
    fi
    # Stale lock from a crashed run
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR"
  else
    echo "climbing-import: lock busy at $LOCK_DIR; exiting"
    exit 0
  fi
fi
echo "$$" >"$LOCK_DIR/pid"
cleanup_lock() { rm -rf "$LOCK_DIR"; }
trap cleanup_lock EXIT

if [[ -n "$NODE_BIN_DIR" ]]; then
  export PATH="${NODE_BIN_DIR}:$PATH"
fi
export PATH="$ROOT/bin:$PATH"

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
export CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN"

# Read Infisical client credentials from the login Keychain into locals only.
# Never echo / log / write these values. practice-import pulls PRACTICE_MCP_WRITE_KEY
# from Infisical itself when given these env vars.
keychain_password() {
  local account="$1"
  security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$account" -w 2>/dev/null || true
}

INFISICAL_CLIENT_ID="$(keychain_password INFISICAL_CLIENT_ID)"
INFISICAL_CLIENT_SECRET="$(keychain_password INFISICAL_CLIENT_SECRET)"

# Run the scripted pipeline. Secrets are not exported into this shell's environment
# for logging; they are passed only to a dedicated practice child when needed.
# The Node CLI dry-runs Practice by default in v0.1; live handoff can use:
#   env INFISICAL_CLIENT_ID=… INFISICAL_CLIENT_SECRET=… practice-import …
run_with_infisical_env() {
  if [[ -n "${INFISICAL_CLIENT_ID}" && -n "${INFISICAL_CLIENT_SECRET}" ]]; then
    env \
      INFISICAL_CLIENT_ID="$INFISICAL_CLIENT_ID" \
      INFISICAL_CLIENT_SECRET="$INFISICAL_CLIENT_SECRET" \
      CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN" \
      "$@"
  else
    echo "climbing-import: Infisical Keychain items missing for service '$KEYCHAIN_SERVICE' (Practice live handoff will need them)" >&2
    env CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN" "$@"
  fi
}

# Clear secret locals after spawning? Keep until process end then unset.
run_with_infisical_env "$ROOT/bin/climbing-import" run \
  --metadata "$META" \
  --places "$PLACES" \
  --state "$STATE" \
  --conditions-csv "$CSV" \
  --review-queue "$REVIEW" \
  --fetch "$FETCH_BACKEND"

unset INFISICAL_CLIENT_ID INFISICAL_CLIENT_SECRET

echo "scripted run complete; agentic follow-up (meter digits / notes / review Q&A) is separate — see skills/climbing-import/SKILL.md"
# Partial sessions resume via state.json completed_session_ids + unprocessed session videos.
