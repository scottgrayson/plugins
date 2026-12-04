---
name: climbing-import
description: Run climbing-import practice and guide scripted jobs and perform agentic follow-ups (meter vision, dew check, prose notes, review Q&A). Use when asked to import climbing sessions from Photos, send boulder/conditions photos to Guide, or process overnight review queues.
disable-model-invocation: true
---

# climbing-import

Two overnight jobs share one Photos metadata scan (dedupe, place-fill, clusters) then diverge:

| Job | Command | Destination |
| --- | --- | --- |
| Practice | `climbing-import practice` | Session videos → Practice + Sessions album |
| Guide | `climbing-import guide` | Guide photos + conditions meters → Guide sink |

Separate **scripted** work (deterministic CLI) from **agentic** work (you). Do not install launchd or run `scripts/install.sh` unless the owner explicitly asks.

## Locate the plugin

```bash
CI_ROOT="$PWD/plugins/climbing-import"
chmod +x "$CI_ROOT/bin/climbing-import" "$CI_ROOT/scripts/"*.sh
(cd "$CI_ROOT" && npm install && npm run build)
CI_BIN="$CI_ROOT/bin/climbing-import"
```

## Scripted first

1. Ensure places + config exist outside the repo (`~/.config/climbing-import/`). Copy from `examples/` — never commit real coordinates. Confirm `practice.excluded_albums` / `guide.excluded_albums` (Projects default: excluded from practice, included in guide).
2. Obtain metadata with **`osxphotos query --json` only** (prefer `--added-after` / `--added-in-last`). Never `osxphotos export --download-missing`.
3. Run each job:

```bash
"$CI_BIN" practice \
  --metadata "$HOME/.config/climbing-import/metadata-practice-latest.json" \
  --places "$HOME/.config/climbing-import/places.json" \
  --state "$HOME/.config/climbing-import/state-practice.json" \
  --review-queue "$HOME/.config/climbing-import/review-practice.json" \
  --fetch stub

"$CI_BIN" guide \
  --metadata "$HOME/.config/climbing-import/metadata-guide-latest.json" \
  --places "$HOME/.config/climbing-import/places.json" \
  --state "$HOME/.config/climbing-import/state-guide.json" \
  --review-queue "$HOME/.config/climbing-import/review-guide.json" \
  --guide-manifest "$HOME/.config/climbing-import/guide-manifest.jsonl" \
  --fetch stub
```

Use `--fetch photokit` on a Mac after compiling `helpers/photokit-fetch` and `helpers/ocr-vision`. Guide always uses **`image --max`** previews (never originals). Practice uses **video720**. `--dry-run`: no state/album/manifest writes and no last-success advance; review queues go to `/tmp` or `--out` (not `~/.config`); Practice reports videos only and plans video paths; Guide reports `pending_ocr` / `would_send` (OCR failure/missing image stays pending, not demoted to guide).

Inspect JSON stdout: `job`, `scripted`, `agentic`.

## Agentic: meter digits (Guide)

For each Guide `agentic` item with `kind: "meter_read"` (after OCR pre-filter pass):

1. Open the Photos item / downsized JPEG (`image --max`) — not full originals.
2. Read **air °C**, **RH %**, **dew °C**, optional **rock °C** with vision.
3. Run the scripted dew check:

```bash
"$CI_BIN" dewcheck --air 20.6 --rh 36 --dew 4.9 --rock 18
```

4. If the check rejects, re-read digits — do not invent values.
5. Conditions feed Guide (Coach reads Guide). Optional local CSV via `--write-conditions-csv` / library helpers only.

## Agentic: prose notes (Practice)

For each `prose_notes` session after Practice clipping: write short bullet notes. Do not embed secrets or private repo URLs.

## Agentic: review queues

Open `review-practice.json` / `review-guide.json`. For each item **one at a time**, ask the owner. Prefer the Photos deep link.

## Practice handoff

Wraps `practice-import` (`CLIMBING_IMPORT_PRACTICE_BIN`). Overnight loads Infisical Keychain items into the child env only. Practice gets **video720** proxies; delete after a **successful** handoff (failed live runs keep proxies for retry). `--activity` is `bouldering` (configurable); indoor/outdoor is a tag. Multi-video plugin sessions become Practice sessions named `Place date (i/n)` — practice-import cannot merge videos into one session. Only exit **0** completes a session. Album Automation failures leave `pending_album_uuids` and do not stop uploads.

## Guide handoff

`ManifestGuideSink` appends JSONL (`uuid`, `kind`, `date`, `place_name`, `preview_path`) then deletes the JPEG. A real Guide upload adapter replaces the sink later.

## Hard rules

- No secrets in the repo or chat logs.
- No personal real place coordinates committed.
- No employer/company brand words.
- Private notes destinations stay outside this public repo.
