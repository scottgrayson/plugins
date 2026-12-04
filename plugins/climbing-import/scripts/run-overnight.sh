#!/usr/bin/env bash
# Overnight scripted run. Invoked by launchd AFTER owner installs (not in this PR).
# - StartCalendarInterval (03:00): missed runs while asleep fire on wake.
# - Lock file: overlapping runs exit cleanly.
# - Incremental osxphotos query (--added-after / --added-in-last); not full library.
# - Keychain Infisical creds: injected into practice-import child env only (never logged).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${CLIMBING_IMPORT_CONFIG:-$HOME/.config/climbing-import}"
PLACES="${CONFIG_DIR}/places.json"
CONFIG_JSON="${CONFIG_DIR}/config.json"
STATE="${CONFIG_DIR}/state.json"
CSV="${CLIMBING_IMPORT_CONDITIONS_CSV:-$CONFIG_DIR/conditions.csv}"
REVIEW="${CONFIG_DIR}/review-queue.json"
META="${CONFIG_DIR}/metadata-latest.json"
LAST_OK="${CONFIG_DIR}/last-success.txt"
LOCK_DIR="${CLIMBING_IMPORT_LOCK_DIR:-$CONFIG_DIR/run.lock}"
LOG_DIR="${HOME}/Library/Logs/climbing-import"
KEYCHAIN_SERVICE="${CLIMBING_IMPORT_KEYCHAIN_SERVICE:-climbing-import}"
PRACTICE_BIN="${CLIMBING_IMPORT_PRACTICE_BIN:-$HOME/.local/share/climbing-import/practice-app/tools/practice-import/bin/practice-import}"
# Prefer nvm/node when Homebrew node is broken (owner example: v23.11.0).
NODE_BIN_DIR="${CLIMBING_IMPORT_NODE_BIN:-$HOME/.nvm/versions/node/v23.11.0/bin}"
# How far back for the first run / when last-success is missing (nights).
ADDED_IN_LAST="${CLIMBING_IMPORT_ADDED_IN_LAST:-2d}"
LIVE_PRACTICE="${CLIMBING_IMPORT_LIVE_PRACTICE:-0}"

mkdir -p "$CONFIG_DIR" "$LOG_DIR"

# --- exclusive lock (mkdir atomic); overlapping runs exit 0 cleanly ---
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  if [[ -f "$LOCK_DIR/pid" ]]; then
    holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then
      echo "climbing-import: another run holds $LOCK_DIR (pid $holder); exiting"
      exit 0
    fi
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

# PATH: ~/.local/bin (osxphotos) + optional Node bin dir ahead of Homebrew.
export PATH="${NODE_BIN_DIR}:${HOME}/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${PATH}"
export PATH="$ROOT/bin:$PATH"
export CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN"

if [[ ! -f "$PLACES" ]]; then
  echo "missing places config: $PLACES (copy examples/places.example.json and edit)" >&2
  exit 1
fi

if ! command -v osxphotos >/dev/null 2>&1; then
  echo "osxphotos not on PATH (expected in ~/.local/bin); cannot query Photos" >&2
  exit 1
fi

# Incremental query — never dump the whole library on the nightly path.
QUERY_ARGS=(query --json)
if [[ -f "$LAST_OK" ]]; then
  since="$(tr -d '[:space:]' <"$LAST_OK")"
  if [[ -n "$since" ]]; then
    QUERY_ARGS+=(--added-after "$since")
  else
    QUERY_ARGS+=(--added-in-last "$ADDED_IN_LAST")
  fi
else
  QUERY_ARGS+=(--added-in-last "$ADDED_IN_LAST")
fi

echo "osxphotos ${QUERY_ARGS[*]}"
osxphotos "${QUERY_ARGS[@]}" >"$META"

FETCH_BACKEND="${CLIMBING_IMPORT_FETCH:-photokit}"

keychain_password() {
  local account="$1"
  security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$account" -w 2>/dev/null || true
}

INFISICAL_CLIENT_ID="$(keychain_password INFISICAL_CLIENT_ID)"
INFISICAL_CLIENT_SECRET="$(keychain_password INFISICAL_CLIENT_SECRET)"

RUN_ARGS=(
  "$ROOT/bin/climbing-import" run
  --metadata "$META"
  --places "$PLACES"
  --state "$STATE"
  --conditions-csv "$CSV"
  --review-queue "$REVIEW"
  --fetch "$FETCH_BACKEND"
  --albums osascript
)
if [[ -f "$CONFIG_JSON" ]]; then
  RUN_ARGS+=(--config "$CONFIG_JSON")
fi
if [[ "$LIVE_PRACTICE" == "1" ]]; then
  RUN_ARGS+=(--live-practice)
else
  RUN_ARGS+=(--dry-run)
fi

if [[ -n "${INFISICAL_CLIENT_ID}" && -n "${INFISICAL_CLIENT_SECRET}" ]]; then
  env \
    INFISICAL_CLIENT_ID="$INFISICAL_CLIENT_ID" \
    INFISICAL_CLIENT_SECRET="$INFISICAL_CLIENT_SECRET" \
    CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN" \
    "${RUN_ARGS[@]}"
else
  echo "climbing-import: Infisical Keychain items missing for service '$KEYCHAIN_SERVICE' (live Practice needs them)" >&2
  env CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN" "${RUN_ARGS[@]}"
fi

unset INFISICAL_CLIENT_ID INFISICAL_CLIENT_SECRET

# Record success timestamp for the next incremental query.
date -u +"%Y-%m-%dT%H:%M:%SZ" >"$LAST_OK"

echo "scripted run complete; agentic follow-up (meter digits / notes / review Q&A) is separate — see skills/climbing-import/SKILL.md"
