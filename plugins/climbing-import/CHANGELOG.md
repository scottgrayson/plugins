# Changelog

## 0.1.0

- Initial **climbing-import** plugin after a real Mac dry run (517 items / 30 days).
- osxphotos field mapping (`original_filename`, `original_filesize`, `imported_by`, `fingerprint`); fingerprint + trim dedupe; place-fill uses full neighbor pool.
- Practice handoff wired (video720 paths, delete after); only exit 0 completes sessions; Osascript album backend on Darwin; incremental `--added-after` / `--added-in-last` query.
- Classification: outdoor confident videos, mixed/tiny review rules, meter timing+place + OCR pre-filter, Practice-album skip, configurable `excluded_albums` / mixed `counts_as_climbing`.
- Keychain Infisical → practice-import child; launchd 03:00 + PATH/`NODE_BIN`; unit tests (Node 22+).
