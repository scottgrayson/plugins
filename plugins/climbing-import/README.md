# climbing-import

Overnight import of climbing media from an Apple Photos (iCloud) library: session videos go to the Practice app for clipping, meter photos become conditions CSV rows, and auto-discovered items are added to the Photos album **Sessions**.

This PR ships **code + unit tests only**. It is **not** installed or run on a Mac yet — the owner approves Mac steps later.

Requires **Node 22+**. Wraps an installed `practice-import` CLI when present.

---

## Scripted vs agentic vs human

| Layer | What | Where |
| --- | --- | --- |
| **SCRIPTED** (deterministic, unit-tested) | Place fill-in, cluster match, classification/routing, dew-point check, CSV write, session grouping, Practice argv, album ensure+idempotent add, lock + resumable state, review queue, PhotoKit fetch planning | `lib/*`, `bin/climbing-import` |
| **AGENTIC** (vision / prose / Q&A) | Read meter digits from images, confirm conditions candidates, write session note bullets, ask the owner about review items **one at a time** | `skills/climbing-import/SKILL.md` |
| **HUMAN (later)** | Install launchd, real places.json, compile PhotoKit helper + Photos grant, Keychain Infisical items | `scripts/install.sh` (do not run yet) |

---

## Performance

1. **Metadata-only** classification first (`osxphotos query --json`).
2. Fetch media **only** when needed:
   - Practice clipping → **video720** (not full originals; clips are 720p anyway)
   - Meter / review previews → **image** JPEG (`--max` long side, default 2000)
   - Screen recordings → video720 + **ffmpeg** mid-frame JPEG, then delete the 720p proxy
3. Prefer Photos UUID / deep link in the review queue over local copies.
4. **New items only** via the state file; **partial sessions resume** (`completed_session_ids`) without duplicating Practice handoffs.
5. Never `osxphotos export --download-missing` (drives Photos UI and has hung).

---

## Credentials (Keychain → Infisical)

The Mac stores Infisical client credentials in the **login Keychain** as generic passwords:

| Field | Value |
| --- | --- |
| Service | `climbing-import` (override with `CLIMBING_IMPORT_KEYCHAIN_SERVICE`) |
| Accounts | `INFISICAL_CLIENT_ID`, `INFISICAL_CLIENT_SECRET` |

`scripts/run-overnight.sh` reads them with:

```bash
security find-generic-password -s "$CLIMBING_IMPORT_KEYCHAIN_SERVICE" -a INFISICAL_CLIENT_ID -w
security find-generic-password -s "$CLIMBING_IMPORT_KEYCHAIN_SERVICE" -a INFISICAL_CLIENT_SECRET -w
```

and passes them **only** into the `practice-import` child environment. They are never written, echoed, or logged. `practice-import` then pulls `PRACTICE_MCP_WRITE_KEY` from Infisical itself.

---

## Schedule, lock, resume

- launchd template uses **`StartCalendarInterval` at 03:00** local. If the Mac is asleep at 03:00, launchd fires the job **on wake**. **`RunAtLoad` is false** (no load loops).
- `scripts/run-overnight.sh` takes a **lock directory** (`~/.config/climbing-import/run.lock` or `CLIMBING_IMPORT_LOCK_DIR`). Overlapping runs exit cleanly.
- State file tracks `processed_uuids` and `completed_session_ids`. Incomplete Practice sessions are **retried**; completed ones are **skipped** (not duplicated). Session video UUIDs are marked processed only after their session completes.

---

## practice-import + Node PATH

Default binary (override with `CLIMBING_IMPORT_PRACTICE_BIN`):

`~/.local/share/climbing-import/practice-app/tools/practice-import/bin/practice-import`

Homebrew Node may be broken on some Macs. Set `CLIMBING_IMPORT_NODE_BIN` to a directory prepended to `PATH` (example: `~/.nvm/versions/node/v23.11.0/bin`).

---

## PhotoKit helper (macOS)

Source: `helpers/photokit-fetch.swift` (tested on macOS 27 / Swift 6.2).

```bash
cd plugins/climbing-import/helpers
swiftc -O -o photokit-fetch photokit-fetch.swift
```

Modes: `original` | `image` | `video720`. JSON line `{uuid,mode,bytes,seconds}`. Exit codes: `2` usage, `3` Photos access not granted, `4` asset not found, `5` timeout.

**Photos permission** is attributed to the responsible process:

- Running from **Terminal** works when Terminal has Photos access (helper Mac-tested this way).
- Under **launchd**, the job may need to run the helper via a **responsible app that already has Photos access**. That launchd Photos wiring remains **UNTESTED**. `scripts/install.sh --config` still does a first foreground helper run to attempt a binary-level TCC grant before loading the agent.

---

## Sessions album

If album **Sessions** does not exist, create it (`tell application "Photos" to make new album named "Sessions"`), then add items idempotently. Memory backend unit-tests cover create-then-add; live osascript path is UNTESTED.

---

## Layout

```
plugins/climbing-import/
  bin/climbing-import
  lib/
  test/ + test/fixtures/
  examples/places.example.json   # fake coordinates only
  helpers/photokit-fetch.swift   # Mac-tested
  helpers/add-to-album.applescript  # UNTESTED
  launchd/*.plist                # UNTESTED / not loaded (03:00 StartCalendarInterval)
  scripts/install.sh             # NOT run in this PR
  scripts/run-overnight.sh
  skills/climbing-import/SKILL.md
```

User config lives **outside** the repo, e.g. `~/.config/climbing-import/places.json`.

---

## Classification (summary)

Each item gets a **category** (`session_video`, `conditions_photo`, `guide_photo`, `ignore`, `review`) and **destinations** (`coach`, `guide`):

- **Sends** album ⇒ climbing media.
- Climbing **videos** ⇒ Coach / Practice (indoor + outdoor). Off-cluster / unsure ⇒ **capture + review**, never ignore because of file size. No person recognition.
- **Photos** default to Guide. Meter/thermometer candidates need **image confirmation** (agentic); timing alone is never enough.
- Apple **Rock Climbing** alone needs a second signal (cluster, climbing neighbor, Sends). Hikes near clusters with only that label ⇒ review/ignore.
- Ignore text/map/blank PNG screenshots and town photos with no climbing signal. WhatsApp usually ignore; review if other climbing signals exist.
- Screen recordings ⇒ review + one mid-frame.
- **Rigs** album excluded from session import.

---

## CLI

```bash
cd plugins/climbing-import
npm install && npm run build
./bin/climbing-import classify --metadata test/fixtures/photos-basic.json --places examples/places.example.json
./bin/climbing-import dewcheck --air 20.6 --rh 36 --dew 4.9
./bin/climbing-import fetch-plan --metadata test/fixtures/photos-basic.json --places examples/places.example.json
./bin/climbing-import run --metadata … --places … --dry-run --fetch stub
```

---

## Short human test steps (later, on Mac)

1. Copy `examples/places.example.json` → `~/.config/climbing-import/places.json` and edit (real coords stay local).
2. Store Infisical Keychain items (service `climbing-import`, accounts above).
3. `osxphotos query --json > /tmp/meta.json` (query only).
4. `climbing-import classify …` and spot-check categories.
5. Agent follows SKILL.md for meter reads + review Q&A.
6. Only after approval: `scripts/install.sh --config` then `--plist`.

---

## Untested on CI / not yet installed

- **launchd** overnight job (plist template; 03:00 calendar interval)
- **Album create/add** via osascript
- Live **`practice-import`** / Infisical handoff
- **launchd Photos access** via a responsible app (Terminal path for the helper is Mac-tested)
