# climbing-import

Overnight import of climbing media from an Apple Photos (iCloud) library: session videos go to the Practice app for clipping, meter photos become conditions CSV rows, and auto-discovered items are added to the Photos album **Sessions**.

This PR ships **code + unit tests only**. It is **not** installed or run on a Mac yet — the owner approves Mac steps later (`scripts/install.sh --config` then `--plist`).

Requires **Node 22+**. Wraps an installed `practice-import` CLI when present.

---

## Scripted vs agentic vs human

| Layer | What | Where |
| --- | --- | --- |
| **SCRIPTED** | Place fill-in (full neighbor pool), fingerprint/trim dedupe, classify/route, OCR meter pre-filter, dew check, CSV, sessions (off-place attach), Practice handoff with video720 paths, Sessions album ensure+add, lock + resumable state | `lib/*`, `bin/climbing-import` |
| **AGENTIC** | Meter digit vision **after** OCR pass, prose notes, review Q&A one at a time | `skills/climbing-import/SKILL.md` |
| **HUMAN (later)** | launchd, places/config (excluded albums, mixed `counts_as_climbing`), Keychain Infisical items | `scripts/install.sh` |

---

## Performance

1. Metadata-only first via **incremental** `osxphotos query --added-after` / `--added-in-last` (not full-library nightly).
2. Fetch only when needed: Practice → **video720**; meters → **image**; screen recordings → mid-frame; delete proxies after handoff.
3. Dedupe by `fingerprint` (union albums) + collapse trimmed copies.
4. New items + resumable `completed_session_ids` (only exit 0 completes a session).
5. Never `osxphotos export --download-missing`.

---

## Config (outside the repo)

`~/.config/climbing-import/config.json` (see `examples/config.example.json`):

- `excluded_albums` — default `["Rigs"]`; owner decides whether to add **Projects**
- `live_practice` — when true (and not `--dry-run`), practice-import runs for real
- places.json `kind: mixed` + optional `counts_as_climbing: true|false` (owner decision per mixed place)

---

## Credentials (Keychain → Infisical)

Service `climbing-import` (override `CLIMBING_IMPORT_KEYCHAIN_SERVICE`), accounts `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET`. Overnight injects them into the practice-import child only; never logged. `practice-import` pulls `PRACTICE_MCP_WRITE_KEY` from Infisical.

---

## Schedule / PATH

- launchd: **`StartCalendarInterval` 03:00** (fires on wake); `RunAtLoad` false; lock dir.
- PATH includes `~/.local/bin` (osxphotos) and `CLIMBING_IMPORT_NODE_BIN` (e.g. nvm node when Homebrew node is broken).
- Default practice-import: `~/.local/share/climbing-import/practice-app/tools/practice-import/bin/practice-import`.

---

## PhotoKit helper

Mac-tested under Terminal. Compile: `swiftc -O -o photokit-fetch photokit-fetch.swift`.  
**launchd Photos access via a responsible app remains UNTESTED.**

---

## Classification highlights

- osxphotos fields: `original_filename`, `original_filesize`, `imported_by` (WhatsApp), `fingerprint`
- Skip Practice album / `practice-*` filenames; excluded albums from config
- Meter candidates: **timing + outdoor place** (labels secondary); never in mixed; OCR pre-filter before agentic
- Outdoor place + ≥10 MB video → confident session; mixed without climbing → review only; tiny/short videos → review
- Off-place videos attach to nearest same-day session (≤90 min) or Photos place name
- PNG screenshots with climbing labels → review

---

## Untested on CI / not yet installed

- launchd overnight job
- osascript album create/add (CLI defaults to osascript on Darwin)
- Live practice-import / Infisical
- launchd Photos access via responsible app
