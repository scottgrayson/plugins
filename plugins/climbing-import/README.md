# climbing-import

Overnight import of climbing media from an Apple Photos (iCloud) library — **two jobs** in one plugin, sharing the Photos metadata scan, dedupe, place matching, and place-fill:

| Job | CLI | What | State / lock / launchd |
| --- | --- | --- | --- |
| **Practice** | `climbing-import practice` | Indoor + outdoor **session videos** → clips → Practice via `practice-import`; Sessions album add | `state-practice.json`, `run-practice.lock`, plist **03:00** |
| **Guide** | `climbing-import guide` | **Boulder / guide photos** + **thermometer/conditions** (timing + outdoor place, Vision OCR pre-filter) → Guide sink | `state-guide.json`, `run-guide.lock`, plist **03:15** |

Coach reads conditions from Guide, so the brain **CSV writer is off by default**. The Guide sink is a **manifest writer** (JSONL) until a real Guide upload adapter lands. Meter pre-filter: `helpers/ocr-vision` (Vision); OCR failure / missing image counts as **pending OCR** (would-check), not “not a meter”. OCR that runs and finds no `%`/degree marks demotes outdoor stills to boulder/guide (unless Photos labels are clearly non-boulder: vehicle/car/engine, food, document/text, screenshot, indoor appliance).

**Code + unit tests** for this PR. Owner-approved Mac install is `scripts/install.sh --config` then `--practice` / `--guide` (or `--all`). Mac dry-runs hardened behavior. A temporary LaunchAgent read Photos fine while logged in (`photokit-fetch` exit 0, no prompt). **Sleep/lock overnight at 03:00 remains unproven.**

Requires **Node 22+**.

---

## Dry-run semantics

`--dry-run` (Practice overnight default until `CLIMBING_IMPORT_LIVE_PRACTICE=1`):

- **No** Sessions album create/add (even with `--albums osascript`)
- **No** Guide manifest write — reports `pending_ocr` / `would_send`
- **No** state write; **no** `last-success` advance
- **No** review-queue writes under `~/.config/climbing-import/` — print + write under `/tmp` or `--out` only
- Practice classifies/reports **videos only** (no guide/meter stills); still **plans video720 paths** for `practice-import --dry-run`
- Empty `/tmp/climbing-import-downloads` is removed at end of run
- Failed / incomplete sessions stay pending so the next live query retries them

`last-success` / `--added-after` advances only when the CLI writes a query cursor on a **live** run (fully complete → now; pending work → oldest pending item date).

---

## Scripted vs agentic vs human

| Layer | What |
| --- | --- |
| **SCRIPTED (shared)** | Incremental osxphotos query, fingerprint/trim dedupe, place-fill (full neighbor pool), cluster match |
| **SCRIPTED (practice)** | Session classify, video720, practice-import (exit 0 only), Sessions album (session videos), lock + resume |
| **SCRIPTED (guide)** | Guide/conditions classify, PhotoKit **`image --max`**, Vision OCR pre-filter, Guide manifest, Sessions album (OCR-confirmed meters only) |
| **AGENTIC** | Meter digit vision after OCR pass, prose notes, review Q&A |
| **HUMAN (later)** | launchd, places/config, Keychain Infisical |

---

## Config (outside the repo)

```json
{
  "practice": { "excluded_albums": ["Rigs", "Projects"], "live_practice": false },
  "guide": { "excluded_albums": ["Rigs"] }
}
```

Projects default: excluded from practice, included in guide (owner confirms).

---

## PhotoKit + OCR helpers

```bash
swiftc -O -o helpers/photokit-fetch helpers/photokit-fetch.swift
swiftc -O -o helpers/ocr-vision helpers/ocr-vision.swift
```

Practice → **video720** (AVAssetExportPreset1280x720 + ~2 Mbps `fileLengthLimit`; target under ~1/5 original); Guide → **`image --max`**. Never originals. Compiled helpers are gitignored. Failed live Practice sessions **keep** 720p copies until the next success or `retained_export_max_age_days` (default 7).

**Photos / Automation access (TCC):**

- Only a **Terminal window Scott opened himself**, or **launchd**, gets Photos access for `photokit-fetch`. Agent-opened Terminal windows are attributed to **Grok Bot** and are denied — do not probe Photos from those.
- Album adds need **Automation → control Photos**. `scripts/install.sh --config` runs a foreground Automation probe (approve once); unanswered prompts at 03:00 time out after ~2 minutes (`-1712`). Album failures are logged, kept as `pending_album_uuids`, and retried next run without blocking uploads.
- Temporary LaunchAgent while logged in: `photokit-fetch` exit 0. Sleep/lock overnight at 03:00 still unproven.

**Practice handoff:** `--activity` is always a detector id (default / only: `bouldering`); indoor/outdoor is a **tag**. Configurable via `practice.practice_activity`. Session videos older than `session_max_age_days` (default 30, by capture date) go to review. practice-import creates **one Practice session per video**; multi-video plugin sessions are named `Place date (i/n)`.
