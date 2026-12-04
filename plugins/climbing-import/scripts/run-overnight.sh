#!/usr/bin/env bash
# Overnight scripted run for one job: practice | guide.
# Invoked by launchd AFTER owner installs (not in this PR).
# - StartCalendarInterval (03:00): missed runs while asleep fire on wake.
# - Per-job lock file: overlapping runs of the same job exit cleanly.
# - Incremental osxphotos query (--added-after / --added-in-last); not full library.
# - Practice: Keychain Infisical → practice-import child only (never logged).
# - Guide: PhotoKit image --max → Guide manifest sink (API adapter later).
set -euo pipefail

JOB="${1:-}"
if [[ "$JOB" != "practice" && "$JOB" != "guide" ]]; then
  echo "usage: run-overnight.sh practice|guide" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${CLIMBING_IMPORT_CONFIG:-$HOME/.config/climbing-import}"
PLACES="${CONFIG_DIR}/places.json"
CONFIG_JSON="${CONFIG_DIR}/config.json"
STATE="${CONFIG_DIR}/state-${JOB}.json"
REVIEW="${CONFIG_DIR}/review-${JOB}.json"
META="${CONFIG_DIR}/metadata-${JOB}-latest.json"
LAST_OK="${CONFIG_DIR}/last-success-${JOB}.txt"
LOCK_DIR="${CLIMBING_IMPORT_LOCK_DIR:-$CONFIG_DIR/run-${JOB}.lock}"
LOG_DIR="${HOME}/Library/Logs/climbing-import"
KEYCHAIN_SERVICE="${CLIMBING_IMPORT_KEYCHAIN_SERVICE:-climbing-import}"
PRACTICE_BIN="${CLIMBING_IMPORT_PRACTICE_BIN:-$HOME/.local/share/climbing-import/practice-app/tools/practice-import/bin/practice-import}"
NODE_BIN_DIR="${CLIMBING_IMPORT_NODE_BIN:-$HOME/.nvm/versions/node/v23.11.0/bin}"
ADDED_IN_LAST="${CLIMBING_IMPORT_ADDED_IN_LAST:-2d}"
LIVE_PRACTICE="${CLIMBING_IMPORT_LIVE_PRACTICE:-0}"
GUIDE_MANIFEST="${CLIMBING_IMPORT_GUIDE_MANIFEST:-$CONFIG_DIR/guide-manifest.jsonl}"

mkdir -p "$CONFIG_DIR" "$LOG_DIR"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  if [[ -f "$LOCK_DIR/pid" ]]; then
    holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then
      echo "climbing-import $JOB: another run holds $LOCK_DIR (pid $holder); exiting"
      exit 0
    fi
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR"
  else
    echo "climbing-import $JOB: lock busy at $LOCK_DIR; exiting"
    exit 0
  fi
fi
echo "$$" >"$LOCK_DIR/pid"
cleanup_lock() { rm -rf "$LOCK_DIR"; }
trap cleanup_lock EXIT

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

echo "climbing-import $JOB: osxphotos ${QUERY_ARGS[*]}"
osxphotos "${QUERY_ARGS[@]}" >"$META"

FETCH_BACKEND="${CLIMBING_IMPORT_FETCH:-photokit}"

RUN_ARGS=(
  "$ROOT/bin/climbing-import" "$JOB"
  --metadata "$META"
  --places "$PLACES"
  --state "$STATE"
  --review-queue "$REVIEW"
  --fetch "$FETCH_BACKEND"
)
if [[ -f "$CONFIG_JSON" ]]; then
  RUN_ARGS+=(--config "$CONFIG_JSON")
fi

if [[ "$JOB" == "practice" ]]; then
  RUN_ARGS+=(--albums osascript)
  if [[ "$LIVE_PRACTICE" == "1" ]]; then
    RUN_ARGS+=(--live-practice)
  else
    RUN_ARGS+=(--dry-run)
  fi

  keychain_password() {
    local account="$1"
    security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$account" -w 2>/dev/null || true
  }
  INFISICAL_CLIENT_ID="$(keychain_password INFISICAL_CLIENT_ID)"
  INFISICAL_CLIENT_SECRET="$(keychain_password INFISICAL_CLIENT_SECRET)"

  if [[ -n "${INFISICAL_CLIENT_ID}" && -n "${INFISICAL_CLIENT_SECRET}" ]]; then
    env \
      INFISICAL_CLIENT_ID="$INFISICAL_CLIENT_ID" \
      INFISICAL_CLIENT_SECRET="$INFISICAL_CLIENT_SECRET" \
      CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN" \
      "${RUN_ARGS[@]}"
  else
    echo "climbing-import practice: Infisical Keychain items missing for service '$KEYCHAIN_SERVICE' (live Practice needs them)" >&2
    env CLIMBING_IMPORT_PRACTICE_BIN="$PRACTICE_BIN" "${RUN_ARGS[@]}"
  fi
  unset INFISICAL_CLIENT_ID INFISICAL_CLIENT_SECRET
else
  # Guide: never write brain CSV by default; Coach reads conditions from Guide.
  RUN_ARGS+=(--guide-manifest "$GUIDE_MANIFEST")
  if [[ "${CLIMBING_IMPORT_DRY_RUN:-0}" == "1" ]]; then
    RUN_ARGS+=(--dry-run)
  fi
  env "${RUN_ARGS[@]}"
fi

date -u +"%Y-%m-%dT%H:%M:%SZ" >"$LAST_OK"
echo "climbing-import $JOB: scripted run complete; agentic follow-up is separate — see skills/climbing-import/SKILL.md"
