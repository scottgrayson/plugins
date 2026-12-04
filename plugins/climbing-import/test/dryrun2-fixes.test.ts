import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  DryRunAlbumBackend,
  MemoryAlbumBackend,
  sessionsAlbumCandidates,
} from "../lib/albums.js";
import { classifyItems } from "../lib/classify.js";
import { matchAllClusters, loadPlaces } from "../lib/clusters.js";
import { applyPlaceFills, fillMissingPlaces } from "../lib/place-fill.js";
import {
  looksLikeMeterText,
  parseOcrToolStdout,
  prefilterMeterCandidate,
} from "../lib/meter-ocr.js";
import {
  resolveConfig,
  runGuidePipeline,
  runPracticePipeline,
} from "../lib/pipeline.js";
import { StubFetchBackend } from "../lib/fetch/stub.js";
import { MemoryGuideSink } from "../lib/guide-sink.js";
import {
  computeQueryCursor,
  emptyState,
  filterNewItems,
  loadState,
  markProcessed,
  saveState,
} from "../lib/state.js";
import type { PhotoItem } from "../lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = HERE.includes("/dist/test")
  ? join(HERE, "..", "..")
  : join(HERE, "..");
const FIXTURE = join(PLUGIN_ROOT, "test", "fixtures", "photos-basic.json");
const PLACES = join(PLUGIN_ROOT, "examples", "places.example.json");

function item(
  p: Partial<PhotoItem> & Pick<PhotoItem, "uuid" | "filename" | "date">,
): PhotoItem {
  return {
    latitude: null,
    longitude: null,
    albums: [],
    labels: [],
    is_screenshot: false,
    is_screen_recording: false,
    ...p,
  };
}

describe("dry-run never writes albums", () => {
  it("DryRunAlbumBackend does not mutate", async () => {
    const dry = new DryRunAlbumBackend();
    const ensured = await dry.ensureAlbum("Sessions");
    assert.equal(ensured.created, false);
    const adds = await dry.addToAlbum("Sessions", ["a", "b"]);
    assert.ok(adds.every((a) => a.skipped && a.detail.includes("dry-run")));
  });

  it("practice dry-run uses DryRunAlbumBackend (no Memory mutation)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-dryalb-"));
    const mem = new MemoryAlbumBackend();
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: true,
      job: "practice",
    });
    // Even if a mutating backend is passed, pipeline replaces it when dry_run.
    const result = await runPracticePipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      albums: mem,
      preferMemoryAlbums: true,
      skipPractice: true,
    });
    assert.equal(result.scripted.album_ensured.created, false);
    assert.ok(
      result.scripted.album_adds.every((a) => a.detail.includes("dry-run")),
    );
    const listed = await mem.listAlbumUuids("Sessions");
    assert.equal(listed.size, 0);
  });
});

describe("query cursor / last-success", () => {
  it("does not advance on dry-run", () => {
    const c = computeQueryCursor({
      dryRun: true,
      live: false,
      pendingItemDates: [],
    });
    assert.equal(c.advance, false);
    assert.equal(c.iso, null);
  });

  it("live with pending uses oldest pending date", () => {
    const c = computeQueryCursor({
      dryRun: false,
      live: true,
      pendingItemDates: [
        "2024-06-02T12:00:00Z",
        "2024-06-01T08:00:00Z",
      ],
    });
    assert.equal(c.advance, true);
    assert.equal(c.iso, "2024-06-01T08:00:00Z");
  });

  it("live complete advances to now", () => {
    const c = computeQueryCursor({
      dryRun: false,
      live: true,
      pendingItemDates: [],
      nowIso: "2024-07-01T00:00:00.000Z",
    });
    assert.equal(c.advance, true);
    assert.equal(c.iso, "2024-07-01T00:00:00.000Z");
  });
});

describe("OCR pre-filter semantics", () => {
  it("parseOcrToolStdout reads JSON text field", () => {
    assert.equal(
      parseOcrToolStdout('{"text":"36% | 4.9C","lines":["36%","4.9C"]}'),
      "36% | 4.9C",
    );
    assert.equal(parseOcrToolStdout("36% | 4.9C"), "36% | 4.9C");
    assert.ok(looksLikeMeterText("36% | 4.9C"));
  });

  it("unavailable OCR → pending would-check (available=false)", async () => {
    const prev = process.env.CLIMBING_IMPORT_OCR_BIN;
    process.env.CLIMBING_IMPORT_OCR_BIN = join(tmpdir(), "missing-ocr-bin");
    const r = await prefilterMeterCandidate("u", "/tmp/nope.jpg");
    assert.equal(r.pass, false);
    assert.equal(r.available, false);
    assert.equal(r.pending, true);
    if (prev === undefined) delete process.env.CLIMBING_IMPORT_OCR_BIN;
    else process.env.CLIMBING_IMPORT_OCR_BIN = prev;
  });

  it("OCR without %/degree → pass=false, pending=false", async () => {
    const r = await prefilterMeterCandidate("u", "x.jpg", async () => "hello world");
    assert.equal(r.pass, false);
    assert.equal(r.available, true);
    assert.equal(r.pending, false);
  });
});

describe("Sessions album candidates", () => {
  it("only session videos + OCR-confirmed meters", () => {
    const uuids = sessionsAlbumCandidates(
      [
        { uuid: "v", category: "session_video", destinations: ["coach"] },
        { uuid: "m-ok", category: "conditions_photo", destinations: ["guide"] },
        { uuid: "m-no", category: "conditions_photo", destinations: ["guide"] },
        { uuid: "g", category: "guide_photo", destinations: ["guide"] },
      ],
      ["m-ok"],
    );
    assert.deepEqual(uuids.sort(), ["m-ok", "v"]);
  });
});

describe("tiny video beats neighbor-join", () => {
  it("0.4 MB review video stays review next to a session", () => {
    const items = [
      item({
        uuid: "big",
        filename: "IMG_1000.MOV",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        labels: ["Rock Climbing"],
        type: "public.movie",
        original_size: 20_000_000,
        duration_s: 30,
      }),
      item({
        uuid: "tiny",
        filename: "IMG_1466.MOV",
        date: "2024-06-01T12:10:00Z",
        latitude: 40.0,
        longitude: -75.0,
        labels: [],
        type: "public.movie",
        original_size: 400_000,
        duration_s: 1,
      }),
    ];
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, loadPlaces(PLACES));
    const classifications = classifyItems(filled, matches);
    const tiny = classifications.find((c) => c.uuid === "tiny")!;
    assert.equal(tiny.category, "review");
    assert.ok(tiny.reasons.some((r) => /tiny/i.test(r)));
  });
});

describe("practice dry-run plans video paths", () => {
  it("does not call practice-import with zero videos", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-plan-"));
    const bin = join(dir, "practice-import");
    writeFileSync(
      bin,
      `#!/usr/bin/env bash
echo "ARGS:$*" >"${dir}/args.txt"
exit 0
`,
    );
    chmodSync(bin, 0o755);
    process.env.CLIMBING_IMPORT_PRACTICE_BIN = bin;
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: true,
      job: "practice",
    });
    const result = await runPracticePipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      albums: new DryRunAlbumBackend(),
      downloadDir: join(dir, "dl"),
    });
    assert.ok(result.scripted.practice_results.length > 0);
    assert.ok(
      result.scripted.practice_results.every((p) => p.video_paths.length > 0),
    );
    assert.ok(result.scripted.practice_results.every((p) => p.planned));
    assert.equal(result.scripted.sessions_completed.length, 0);
    assert.equal(result.scripted.query_cursor.advance, false);
    const args = readFileSync(join(dir, "args.txt"), "utf8");
    assert.ok(args.includes(".720.mp4"));
    assert.ok(args.includes("--dry-run"));
    delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
  });
});

describe("guide dry-run + fingerprints + outdoor stills", () => {
  it("guide dry-run writes no manifest and reports would-send", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-gdry-"));
    const manifest = join(dir, "guide.jsonl");
    const sink = new MemoryGuideSink();
    class PathFetch extends StubFetchBackend {
      async fetchOriginal(req: { uuid: string }) {
        const path = join(dir, `${req.uuid}.jpg`);
        writeFileSync(path, "jpeg");
        return { uuid: req.uuid, path, stub: false };
      }
    }
    const config = resolveConfig(
      {
        places_path: PLACES,
        state_path: join(dir, "state-guide.json"),
        review_queue_path: join(dir, "r.json"),
        guide_manifest_path: manifest,
        dry_run: true,
        job: "guide",
      },
      "guide",
    );
    const result = await runGuidePipeline(FIXTURE, config, {
      fetch: new PathFetch(),
      guideSink: sink,
      ocrExtract: async () => "36%",
      skipGuideHandoff: true,
    });
    assert.equal(result.scripted.guide_handoff.dry_run, true);
    assert.ok(result.scripted.guide_handoff.would_send.length >= 1);
    assert.equal(sink.entries.length, 0);
    assert.equal(existsSync(manifest), false);
    assert.equal(result.scripted.guide_entries.length, 0);
    assert.equal(result.scripted.query_cursor.advance, false);
  });

  it("processed fingerprints skip later copies with new uuids", () => {
    let state = emptyState();
    state = markProcessed(state, ["u1"], ["fp-same"]);
    const items = [
      item({
        uuid: "u2",
        filename: "IMG_1.HEIC",
        date: "2024-06-01T12:00:00Z",
        fingerprint: "fp-same",
      }),
      item({
        uuid: "u3",
        filename: "IMG_2.HEIC",
        date: "2024-06-01T12:01:00Z",
        fingerprint: "fp-other",
      }),
    ];
    const neu = filterNewItems(items, state);
    assert.deepEqual(
      neu.map((i) => i.uuid),
      ["u3"],
    );
  });

  it("state v2 migrates to v4 with fingerprints", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-fp-"));
    const path = join(dir, "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        version: 2,
        processed_uuids: ["a"],
        completed_session_ids: [],
        updated_at: "2024-01-01T00:00:00.000Z",
      }),
    );
    const state = loadState(path);
    assert.equal(state.version, 4);
    assert.deepEqual(state.processed_fingerprints, []);
    assert.deepEqual(state.pending_album_uuids, []);
    saveState(path, markProcessed(state, ["b"], ["fp1"]));
    const re = loadState(path);
    assert.ok(re.processed_fingerprints.includes("fp1"));
  });

  it("outdoor still without meter marks → guide_photo boulder candidate", () => {
    const items = [
      item({
        uuid: "still",
        filename: "IMG_1458.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        labels: ["Person"],
        type: "public.jpeg",
      }),
    ];
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, loadPlaces(PLACES));
    const classifications = classifyItems(filled, matches);
    assert.equal(classifications[0].category, "guide_photo");
    assert.ok(classifications[0].destinations.includes("guide"));
  });
});
