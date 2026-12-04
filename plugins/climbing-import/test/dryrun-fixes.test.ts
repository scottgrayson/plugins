import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { normalizePhotoRecord, loadMetadataJson } from "../lib/metadata.js";
import {
  collapseTrimmedCopies,
  dedupeByFingerprint,
  fileStem,
} from "../lib/dedupe.js";
import { classifyItems } from "../lib/classify.js";
import { matchAllClusters, loadPlaces, placeCountsAsClimbing } from "../lib/clusters.js";
import { fillMissingPlaces, applyPlaceFills } from "../lib/place-fill.js";
import { looksLikeMeterText } from "../lib/meter-ocr.js";
import { groupSessions } from "../lib/sessions.js";
import { resolveConfig, runPipeline } from "../lib/pipeline.js";
import { StubFetchBackend } from "../lib/fetch/stub.js";
import { MemoryAlbumBackend } from "../lib/albums.js";
import { filterNewUuids, loadState, markProcessed, saveState } from "../lib/state.js";
import type { PhotoItem } from "../lib/types.js";
import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = HERE.includes("/dist/test")
  ? pathJoin(HERE, "..", "..")
  : pathJoin(HERE, "..");
const PLACES = pathJoin(PLUGIN_ROOT, "examples", "places.example.json");
const FIXTURE = pathJoin(PLUGIN_ROOT, "test", "fixtures", "photos-basic.json");

function item(p: Partial<PhotoItem> & Pick<PhotoItem, "uuid" | "filename" | "date">): PhotoItem {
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

describe("metadata mapping (osxphotos fields)", () => {
  it("prefers original_filename and original_filesize; WhatsApp via imported_by", () => {
    const n = normalizePhotoRecord({
      uuid: "u1",
      filename: "INTERNAL-UUID.HEIC",
      original_filename: "IMG_5750.HEIC",
      original_filesize: 12345,
      date: "2024-06-01T12:00:00Z",
      albums: [],
      labels: [],
      imported_by: ["net.whatsapp.WhatsApp"],
      fingerprint: "abc",
    });
    assert.equal(n.filename, "IMG_5750.HEIC");
    assert.equal(n.original_size, 12345);
    assert.equal(n.source_app, "WhatsApp");
    assert.equal(n.fingerprint, "abc");
  });

  it("fixture loads IMG_ names from original_filename", () => {
    const items = loadMetadataJson(FIXTURE);
    assert.ok(items.some((i) => i.filename === "IMG_1000.MOV"));
    assert.ok(items.every((i) => !i.filename.includes("ABCDEF")));
    const wa = items.find((i) => i.uuid === "whatsapp-plain")!;
    assert.equal(wa.source_app, "WhatsApp");
  });
});

describe("dedupe fingerprint + trimmed copies", () => {
  it("unions albums across fingerprint copies", () => {
    const items = [
      item({
        uuid: "a",
        filename: "IMG_1.MOV",
        date: "2024-06-01T12:00:00Z",
        fingerprint: "same",
        albums: ["Rigs"],
        labels: [],
        original_size: 10,
      }),
      item({
        uuid: "b",
        filename: "IMG_1.MOV",
        date: "2024-06-01T12:00:00Z",
        fingerprint: "same",
        albums: ["Sends"],
        labels: ["Bouldering"],
        original_size: 10,
      }),
    ];
    const { items: out, dropped_uuids } = dedupeByFingerprint(items);
    assert.equal(out.length, 1);
    assert.equal(dropped_uuids.length, 1);
    assert.ok(out[0].albums.includes("Rigs"));
    assert.ok(out[0].albums.includes("Sends"));
  });

  it("collapses same stem within the same minute", () => {
    assert.equal(fileStem("IMG_1 (1).MOV"), "img_1");
    const items = [
      item({
        uuid: "orig",
        filename: "IMG_9.MOV",
        date: "2024-06-01T12:00:10Z",
        original_size: 20_000_000,
      }),
      item({
        uuid: "trim",
        filename: "IMG_9.MOV",
        date: "2024-06-01T12:00:40Z",
        original_size: 5_000_000,
      }),
    ];
    const { items: out, dropped_uuids } = collapseTrimmedCopies(items);
    assert.equal(out.length, 1);
    assert.equal(out[0].uuid, "orig");
    assert.deepEqual(dropped_uuids, ["trim"]);
  });
});

describe("classification dry-run rules", () => {
  const places = loadPlaces(PLACES);

  it("skips Practice album / practice-* filename", () => {
    const items = [
      item({
        uuid: "p1",
        filename: "practice-clip.mp4",
        date: "2024-06-01T12:00:00Z",
        albums: [],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 20_000_000,
      }),
      item({
        uuid: "p2",
        filename: "IMG_1.MOV",
        date: "2024-06-01T12:05:00Z",
        albums: ["Practice"],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 20_000_000,
      }),
    ];
    const matches = matchAllClusters(items, places);
    const c = classifyItems(items, matches);
    assert.equal(c.find((x) => x.uuid === "p1")!.category, "ignore");
    assert.equal(c.find((x) => x.uuid === "p2")!.category, "ignore");
  });

  it("large video in outdoor place is confident session", () => {
    const items = [
      item({
        uuid: "big",
        filename: "IMG_9.MOV",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        albums: [],
        labels: [],
        type: "public.movie",
        original_size: 15_000_000,
        duration_s: 20,
      }),
    ];
    const matches = matchAllClusters(items, places);
    const c = classifyItems(items, matches);
    assert.equal(c[0].category, "session_video");
    assert.ok(c[0].reasons.some((r) => /outdoor place/i.test(r)));
  });

  it("mixed place without climbing → review only", () => {
    const mixed = places.find((p) => p.name === "Example Mixed Campus")!;
    assert.equal(placeCountsAsClimbing(mixed), false);
    const items = [
      item({
        uuid: "mx",
        filename: "IMG_9.MOV",
        date: "2024-06-01T12:00:00Z",
        latitude: mixed.lat,
        longitude: mixed.lon,
        albums: [],
        labels: [],
        type: "public.movie",
        original_size: 20_000_000,
        duration_s: 30,
      }),
    ];
    const matches = matchAllClusters(items, places);
    const c = classifyItems(items, matches);
    assert.equal(c[0].category, "review");
    assert.deepEqual(c[0].destinations, []);
  });

  it("tiny/short video → review", () => {
    const items = [
      item({
        uuid: "tiny",
        filename: "IMG_9.MOV",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        albums: ["Sends"],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 500_000,
        duration_s: 1,
      }),
    ];
    const matches = matchAllClusters(items, places);
    const c = classifyItems(items, matches);
    assert.equal(c[0].category, "review");
  });

  it("meter candidate from timing + outdoor place (labels secondary)", () => {
    const items = [
      item({
        uuid: "v",
        filename: "IMG_1.MOV",
        date: "2024-06-01T14:00:00-04:00",
        latitude: 40.0,
        longitude: -75.0,
        albums: ["Sends"],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 20_000_000,
      }),
      item({
        uuid: "still",
        filename: "IMG_2.HEIC",
        date: "2024-06-01T14:20:00-04:00",
        latitude: 40.0001,
        longitude: -75.0001,
        albums: [],
        labels: [],
        type: "public.heic",
        original_size: 2_000_000,
      }),
    ];
    const matches = matchAllClusters(items, places);
    const c = classifyItems(items, matches);
    const still = c.find((x) => x.uuid === "still")!;
    assert.equal(still.category, "conditions_photo");
    assert.equal(still.needs_meter_ocr, true);
  });

  it("PNG screenshot with climbing label → review", () => {
    const items = [
      item({
        uuid: "png",
        filename: "IMG_1246.PNG",
        date: "2024-06-01T12:00:00Z",
        albums: [],
        labels: ["Bouldering"],
        is_screenshot: true,
        type: "public.png",
      }),
    ];
    const matches = matchAllClusters(items, places);
    const c = classifyItems(items, matches);
    assert.equal(c[0].category, "review");
  });

  it("mixed place Outdoor label alone does not set environment outdoor", () => {
    const mixed = places.find((p) => p.name === "Example Mixed Campus")!;
    const items = [
      item({
        uuid: "o",
        filename: "IMG_1.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: mixed.lat,
        longitude: mixed.lon,
        labels: ["Outdoor"],
      }),
    ];
    const matches = matchAllClusters(items, places);
    assert.equal(matches[0].environment, "unknown");
  });
});

describe("OCR pre-filter + place-fill neighbor pool + sessions", () => {
  it("looksLikeMeterText requires % or degree marks", () => {
    assert.equal(looksLikeMeterText("hello world"), false);
    assert.equal(looksLikeMeterText("RH 36%"), true);
    assert.equal(looksLikeMeterText("20.6°C"), true);
  });

  it("place-fill uses prior processed GPS neighbors", () => {
    const oldGps = item({
      uuid: "old",
      filename: "IMG_0100.HEIC",
      date: "2024-06-01T12:00:00Z",
      latitude: 40.0,
      longitude: -75.0,
    });
    const newbie = item({
      uuid: "new",
      filename: "IMG_0101.HEIC",
      date: "2024-06-01T12:10:00Z",
    });
    // Simulate: only "new" is in the new-uuid set, but pool includes old.
    const fills = fillMissingPlaces([oldGps, newbie]);
    const filledNew = applyPlaceFills([newbie], fills.filter((f) => f.uuid === "new"));
    assert.equal(filledNew[0].latitude, 40.0);
    assert.equal(fills.find((f) => f.uuid === "new")!.method, "nearest_neighbor");
  });

  it("off-place video joins nearest same-day session within 90 min", () => {
    const places = loadPlaces(PLACES);
    const items = [
      item({
        uuid: "on",
        filename: "IMG_1.MOV",
        date: "2024-06-01T14:00:00-04:00",
        latitude: 40.0,
        longitude: -75.0,
        albums: ["Sends"],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 20_000_000,
      }),
      item({
        uuid: "off",
        filename: "IMG_2.MOV",
        date: "2024-06-01T14:30:00-04:00",
        latitude: 41.5,
        longitude: -73.5,
        albums: [],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 12_000_000,
        photos_place_name: "Overlook",
      }),
    ];
    const filled = items;
    const matches = matchAllClusters(filled, places);
    const classifications = classifyItems(filled, matches);
    const sessions = groupSessions(filled, classifications, matches);
    const s = sessions.find((x) => x.location === "Example Crag North");
    assert.ok(s);
    assert.ok(s!.item_uuids.includes("off"));
  });
});

describe("practice handoff wiring + exit codes", () => {
  it("only exit 0 completes a session; missing binary does not", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-prac-"));
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: false,
      live_practice: false,
      job: "practice",
    });
    // No practice-import on PATH → exitCode null → sessions_completed empty
    const prev = process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    process.env.CLIMBING_IMPORT_PRACTICE_BIN = join(dir, "missing-practice-import");
    const result = await runPipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      albums: new MemoryAlbumBackend(),
      preferMemoryAlbums: true,
      skipStateWrite: false,
    });
    assert.equal(result.scripted.sessions_completed.length, 0);
    if (prev === undefined) delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    else process.env.CLIMBING_IMPORT_PRACTICE_BIN = prev;
  });

  it("mock practice-import exit 0 completes session and can receive video paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-prac2-"));
    const bin = join(dir, "practice-import");
    writeFileSync(
      bin,
      `#!/usr/bin/env bash
set -euo pipefail
# echo args for debugging without secrets
echo "ok paths:$*"
exit 0
`,
    );
    chmodSync(bin, 0o755);
    process.env.CLIMBING_IMPORT_PRACTICE_BIN = bin;
    process.env.INFISICAL_CLIENT_ID = "test-id";
    process.env.INFISICAL_CLIENT_SECRET = "test-secret";

    class PathFetch extends StubFetchBackend {
      async fetchOriginal(req: { uuid: string; purpose: string }) {
        const path = join(dir, `${req.uuid}.mp4`);
        writeFileSync(path, "proxy");
        return { uuid: req.uuid, path, stub: false };
      }
    }

    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: false,
      live_practice: true,
      job: "practice",
    });
    const result = await runPipeline(FIXTURE, config, {
      fetch: new PathFetch(),
      albums: new MemoryAlbumBackend(),
      preferMemoryAlbums: true,
    });
    assert.ok(result.scripted.sessions_completed.length > 0);
    assert.ok(result.scripted.practice_results.every((p) => p.ok));
    delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    delete process.env.INFISICAL_CLIENT_ID;
    delete process.env.INFISICAL_CLIENT_SECRET;
  });
});
