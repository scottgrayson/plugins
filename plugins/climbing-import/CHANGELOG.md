# Changelog

## 0.1.0

- Split into **practice** and **guide** overnight jobs (shared scan/dedupe/place-fill).
- Dry-run: no album writes, no Guide manifest, no last-success advance; Practice plans video paths.
- Query cursor advances last-success only on live runs (pending → oldest item date).
- Vision OCR helper (`helpers/ocr-vision`); meter only if OCR finds %/degree; else outdoor stills → guide.
- Sessions album: session videos + OCR-confirmed meters only.
- Tiny/short videos win over neighbor-join; fingerprints persisted in state v3.
- Mac dry-run field mapping, Practice handoff, incremental query, PATH/`NODE_BIN`.
