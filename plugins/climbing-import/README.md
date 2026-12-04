# climbing-import

Overnight import of climbing media from an Apple Photos (iCloud) library — **two jobs** in one plugin, sharing the Photos metadata scan, dedupe, place matching, and place-fill:

| Job | CLI | What | State / lock / launchd |
| --- | --- | --- | --- |
| **Practice** | `climbing-import practice` | Indoor + outdoor **session videos** → clips → Practice via `practice-import`; Sessions album add | `state-practice.json`, `run-practice.lock`, plist **03:00** |
| **Guide** | `climbing-import guide` | **Boulder / guide photos** + **thermometer/conditions** (timing + outdoor place, Vision OCR pre-filter) → Guide sink | `state-guide.json`, `run-guide.lock`, plist **03:15** |

Coach reads conditions from Guide, so the brain **CSV writer is off by default**. The Guide sink is a **manifest writer** (JSONL) until a real Guide upload adapter lands. Meter pre-filter: `helpers/ocr-vision` (Vision); a candidate is a meter only if OCR finds `%` or a degree/temperature mark — otherwise outdoor stills become boulder/guide candidates (or review if OCR is unavailable).

**Code + unit tests** for this PR. Owner-approved Mac install is `scripts/install.sh --config` then `--practice` / `--guide` (or `--all`). A Mac dry-run was used to harden behavior; launchd overnight remains UNTESTED until the owner installs.

Requires **Node 22+**.

---

## Dry-run semantics

`--dry-run` (Practice overnight default until `CLIMBING_IMPORT_LIVE_PRACTICE=1`):

- **No** Sessions album create/add (even with `--albums osascript`)
- **No** Guide manifest write — reports `pending_ocr` / `would_send`
- **No** state write; **no** `last-success` advance
- Practice still **plans video720 paths** and passes them to `practice-import --dry-run` (never calls it with zero videos)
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

Practice → **video720**; Guide → **`image --max`**. Never originals.  
**launchd Photos access via a responsible app remains UNTESTED.**
