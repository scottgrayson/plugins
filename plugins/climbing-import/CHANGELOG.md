# Changelog

## 0.1.0

- Live-run harden: activity=`bouldering` (+ indoor/outdoor tag); album errors non-fatal with pending retry + Automation install probe; retain failed 720p until success/max-age; tighter video720 bitrate; session max-age (30d); practice-import JSON summary in state/log; Photos TCC docs (owner Terminal / launchd only).
- Split into **practice** and **guide** overnight jobs (shared scan/dedupe/place-fill).
- Dry-run: no album writes, no Guide manifest, no last-success advance; Practice plans video paths.
- Query cursor advances last-success only on live runs (pending → oldest item date).
- Vision OCR helper (`helpers/ocr-vision`); meter only if OCR finds %/degree; else outdoor stills → guide.
- OCR failure / missing image → **pending OCR** (would-check), not demote to guide.
- Outdoor still → guide skips clear non-boulder Photos labels (vehicle/car/engine, food, document, screenshot, appliance).
- Practice job reports videos only (no guide/meter stills).
- Dry-run review queues: `/tmp` or `--out` only (never `~/.config/climbing-import/`).
- Compiled helpers gitignored; empty download dir cleaned at end of run.
- Photos LaunchAgent while logged in tested OK; sleep/lock at 03:00 still unproven.
- Sessions album: session videos + OCR-confirmed meters only.
- Tiny/short videos win over neighbor-join; fingerprints persisted in state v3.
- Mac dry-run field mapping, Practice handoff, incremental query, PATH/`NODE_BIN`.
