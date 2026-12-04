# Changelog

## 0.1.0

- Split into **two overnight jobs** sharing scan/dedupe/place-fill/clusters:
  - `climbing-import practice` — session videos → Practice + Sessions album (own state/lock/plist 03:00)
  - `climbing-import guide` — guide + conditions photos → Guide manifest sink (own state/lock/plist 03:15)
- Guide previews via PhotoKit **`image --max`** only (never originals); manifest JSONL until Guide API adapter.
- Conditions CSV **off by default** (Coach reads Guide); dew-point + conditions-row remain as library helpers.
- Config: per-job `excluded_albums` — Practice defaults Rigs+Projects; Guide defaults Rigs (Projects included until owner confirms).
- Mac dry-run fixes: osxphotos field mapping, Practice video720 handoff, exit-0-only complete, Osascript albums, incremental query, fingerprint/trim dedupe, outdoor meters + OCR pre-filter, PATH/`NODE_BIN`.
- Unit tests (Node 22+).
