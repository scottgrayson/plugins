# climbing-import

Overnight import of climbing media from an Apple Photos (iCloud) library: session videos go to the Practice app for clipping, meter photos become conditions CSV rows, and auto-discovered items are added to the Photos album **Sessions**.

This PR ships **code + unit tests only**. It is **not** installed or run on a Mac yet — the owner approves Mac steps later.

Requires **Node 22+**. Wraps an installed `practice-import` CLI when present (`PRACTICE_MCP_WRITE_KEY` from the environment at call time only — never committed or logged).

---

## Scripted vs agentic vs human

| Layer | What | Where |
| --- | --- | --- |
| **SCRIPTED** (deterministic, unit-tested) | Place fill-in, cluster match, classification/routing, dew-point check, CSV write, session grouping, Practice argv, album idempotency, state file, review queue JSON, PhotoKit fetch planning + mocked helper | `lib/*`, `bin/climbing-import` |
| **AGENTIC** (vision / prose / Q&A) | Read meter digits from images, confirm conditions candidates, write session note bullets, ask the owner about review items **one at a time** | `skills/climbing-import/SKILL.md` |
| **HUMAN (later)** | Install launchd, real places.json, compile PhotoKit helper + Photos grant, approve Practice live handoff | `scripts/install.sh` (do not run yet) |

---

## Performance

1. **Metadata-only** classification first (`osxphotos query --json`).
2. Fetch media **only** when needed:
   - Practice clipping → **video720** (not full originals; clips are 720p anyway)
   - Meter / review previews → **image** JPEG (`--max` long side, default 2000)
   - Screen recordings → video720 + **ffmpeg** mid-frame JPEG, then delete the 720p proxy
3. Prefer Photos UUID / deep link in the review queue over local copies.
4. **New items only** via the processed-UUID state file.
5. Never `osxphotos export --download-missing` (drives Photos UI and has hung).

---

## PhotoKit helper (macOS)

Source: `helpers/photokit-fetch.swift` (tested on macOS 27 / Swift 6.2).

Compile on a Mac:

```bash
cd plugins/climbing-import/helpers
swiftc -O -o photokit-fetch photokit-fetch.swift
```

Point the pipeline at the binary with `CLIMBING_IMPORT_PHOTOKIT_BIN` or leave the default `helpers/photokit-fetch`.

Modes: `original` | `image` | `video720`. Prints one JSON line `{uuid,mode,bytes,seconds}`. Exit codes: `2` usage, `3` Photos access not granted, `4` asset not found, `5` timeout.

**Photos permission** is attributed to the responsible process:

- Running from Terminal works when **Terminal** has Photos access.
- Under **launchd**, the compiled binary needs its **own** one-time Photos grant. `scripts/install.sh --config` compiles the helper and does a **first foreground run** to trigger that prompt (before loading the LaunchAgent).

---

## Layout

```
plugins/climbing-import/
  bin/climbing-import          # CLI
  lib/                         # TypeScript (scripted pipeline)
  test/ + test/fixtures/       # unit tests + fake GPS fixtures
  examples/places.example.json # fake coordinates only
  helpers/photokit-fetch.swift # PhotoKit helper (Mac-tested)
  helpers/add-to-album.applescript  # UNTESTED album glue
  launchd/*.plist              # overnight template (UNTESTED / not loaded)
  scripts/install.sh           # NOT run in this PR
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

Place fill-in and dew-point rules are documented in code (`lib/place-fill.ts`, `lib/dewpoint.ts`).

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
2. `osxphotos query --json > /tmp/meta.json` (query only).
3. `climbing-import classify --metadata /tmp/meta.json --places ~/.config/climbing-import/places.json` and spot-check categories.
4. Agent follows SKILL.md for meter reads + review Q&A.
5. Only after approval: `scripts/install.sh --config` (compile helper + Photos grant prompt) then `--plist`.

---

## Untested on CI / not yet installed

- **launchd** overnight job (plist template only)
- **Album add** via osascript (`helpers/add-to-album.applescript`)
- Live **`practice-import`** handoff
- End-to-end overnight run on a Mac (helper itself was Mac-tested; wiring under launchd is not)
