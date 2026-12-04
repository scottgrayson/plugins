# climbing-import

Overnight import of climbing media from an Apple Photos (iCloud) library — **two jobs** in one plugin, sharing the Photos metadata scan, dedupe, place matching, and place-fill:

| Job | CLI | What | State / lock / launchd |
| --- | --- | --- | --- |
| **Practice** | `climbing-import practice` | Indoor + outdoor **session videos** → clips → Practice via `practice-import`; Sessions album add | `state-practice.json`, `run-practice.lock`, plist **03:00** |
| **Guide** | `climbing-import guide` | **Boulder / guide photos** + **thermometer/conditions** (timing + outdoor place, OCR pre-filter) → Guide sink | `state-guide.json`, `run-guide.lock`, plist **03:15** |

Coach reads conditions from Guide, so the brain **CSV writer is off by default** (dew-point + conditions-row helpers stay as a library). The Guide sink is a **manifest writer** (JSONL: uuid, kind, date, place name, downsized JPEG path; JPEG deleted after hand-off). A real Guide upload adapter lands in a follow-up.

This PR ships **code + unit tests only**. It is **not** installed or run on a Mac yet — the owner approves Mac steps later (`scripts/install.sh --config` then `--practice` / `--guide` or `--all`).

Requires **Node 22+**.

---

## Scripted vs agentic vs human

| Layer | What | Where |
| --- | --- | --- |
| **SCRIPTED (shared)** | Incremental osxphotos query, fingerprint/trim dedupe, place-fill (full neighbor pool), cluster match | `lib/scan.ts`, `lib/metadata.ts`, … |
| **SCRIPTED (practice)** | Session classify, video720 fetch, practice-import handoff (exit 0 only), Sessions album, lock + resume | `lib/pipeline.ts` `runPracticePipeline` |
| **SCRIPTED (guide)** | Guide/conditions classify, PhotoKit **`image --max`** previews (never originals), OCR pre-filter, Guide manifest sink | `runGuidePipeline`, `lib/guide-sink.ts` |
| **AGENTIC** | Meter digit vision **after** OCR pass, prose notes, review Q&A | `skills/climbing-import/SKILL.md` |
| **HUMAN (later)** | launchd, places/config (excluded albums, mixed `counts_as_climbing`), Keychain Infisical | `scripts/install.sh` |

---

## Config (outside the repo)

`~/.config/climbing-import/config.json` (see `examples/config.example.json`):

```json
{
  "practice": { "excluded_albums": ["Rigs", "Projects"], "live_practice": false },
  "guide": { "excluded_albums": ["Rigs"] }
}
```

- **Practice** defaults: exclude **Rigs** + **Projects**
- **Guide** defaults: exclude **Rigs** only (Projects included until owner confirms)
- places.json `kind: mixed` + optional `counts_as_climbing: true|false`

---

## Credentials (Practice only)

Keychain service `climbing-import`: `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET` → practice-import child only. `practice-import` pulls `PRACTICE_MCP_WRITE_KEY` from Infisical.

---

## Schedule / PATH

- Practice plist: **03:00**; Guide plist: **03:15** (`StartCalendarInterval`, fires on wake)
- PATH includes `~/.local/bin` (osxphotos) and `CLIMBING_IMPORT_NODE_BIN`
- Incremental query: `--added-after` / `--added-in-last` (not full-library nightly)

---

## PhotoKit helper

Mac-tested under Terminal. Compile: `swiftc -O -o photokit-fetch photokit-fetch.swift`.  
Practice → **video720**; Guide → **`image --max`** (default long side 1000). Never originals for either job.  
**launchd Photos access via a responsible app remains UNTESTED.**

---

## Classification highlights

- osxphotos: `original_filename`, `original_filesize`, `imported_by` (WhatsApp), `fingerprint`
- Skip Practice album / `practice-*`; excluded albums per job from config
- Meters: timing + outdoor place; OCR pre-filter; Guide destination only
- Outdoor ≥10 MB video → confident Practice session; mixed without climbing → review
- PNG screenshots with climbing labels → review

---

## Untested on CI / not yet installed

- launchd overnight jobs (practice + guide)
- osascript album create/add (Practice defaults to osascript on Darwin)
- Live practice-import / Infisical
- Real Guide API upload (manifest sink only for now)
- launchd Photos access via a responsible app
