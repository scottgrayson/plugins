---
name: climbing-import
description: Run the climbing-import scripted pipeline and perform agentic follow-ups (meter vision, dew check, prose notes, review Q&A). Use when asked to import climbing sessions from Photos, read condition meters, or process the overnight review queue.
disable-model-invocation: true
---

# climbing-import

Separate **scripted** work (deterministic CLI) from **agentic** work (you). Do not install launchd or run `scripts/install.sh` unless the owner explicitly asks.

## Locate the plugin

```bash
CI_ROOT="$PWD/plugins/climbing-import"
chmod +x "$CI_ROOT/bin/climbing-import" "$CI_ROOT/scripts/"*.sh
(cd "$CI_ROOT" && npm install && npm run build)
CI_BIN="$CI_ROOT/bin/climbing-import"
```

## Scripted first

1. Ensure places config exists outside the repo (`~/.config/climbing-import/places.json`). Copy from `examples/places.example.json` if needed — never commit real coordinates.
2. Obtain metadata with **`osxphotos query --json` only**. Never `osxphotos export --download-missing`.
3. Run classification / overnight scripted pass:

```bash
"$CI_BIN" run \
  --metadata "$HOME/.config/climbing-import/metadata-latest.json" \
  --places "$HOME/.config/climbing-import/places.json" \
  --state "$HOME/.config/climbing-import/state.json" \
  --conditions-csv "${CLIMBING_IMPORT_CONDITIONS_CSV:-$HOME/.config/climbing-import/conditions.csv}" \
  --review-queue "$HOME/.config/climbing-import/review-queue.json" \
  --fetch stub
```

Use `--fetch photokit` on a Mac after compiling `helpers/photokit-fetch` (`swiftc -O -o photokit-fetch photokit-fetch.swift`) and granting Photos access to that binary. `--dry-run` skips state writes.

Inspect JSON stdout: `scripted` vs `agentic` arrays.

## Agentic: meter digits

For each `agentic` item with `kind: "meter_read"` (or classifications with `needs_meter_confirm`):

1. Open the Photos item via `photos_ref` / uuid (fetch `--mode image` JPEG only if required — not full originals).
2. Read **air °C**, **RH %**, **dew °C**, optional **rock °C** with vision.
3. Run the scripted dew check:

```bash
"$CI_BIN" dewcheck --air 20.6 --rh 36 --dew 4.9 --rock 18
```

4. If the check rejects, re-read digits or mark the row `reject` — do not invent values.
5. Append-worthy rows go through a re-run of `run` with meter readings supplied by the owner tooling, or write CSV via the library; keep `source_uuid` as the Photos uuid.

## Agentic: prose notes

For each `prose_notes` session after Practice clipping: write short bullet notes (conditions, session focus). Do not embed secrets or private repo URLs.

## Agentic: review queue

Open `review-queue.json`. For each item **one at a time**, ask the owner what to do (import / ignore / guide-only). Prefer the Photos deep link; do not dump full-resolution local copies into chat.

## Practice handoff

The scripted layer wraps the installed `practice-import` CLI (`--name --date --tags --location --activity --dry-run --json`). Default binary: `~/.local/share/climbing-import/practice-app/tools/practice-import/bin/practice-import` (`CLIMBING_IMPORT_PRACTICE_BIN`). Overnight runs load Infisical Keychain items (`CLIMBING_IMPORT_KEYCHAIN_SERVICE`, default `climbing-import`) into the child env only; `practice-import` pulls `PRACTICE_MCP_WRITE_KEY` from Infisical. Never write/echo/log secrets. Practice gets **video720** proxies; delete them after clipping. Optional `CLIMBING_IMPORT_NODE_BIN` prepends a Node bin dir to `PATH`.

## Hard rules

- No secrets in the repo or chat logs.
- No personal real place coordinates committed.
- No employer/company brand words.
- Private notes / conditions CSV destinations stay outside this public repo.
