import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  applyConfigFile,
  excludedAlbumsForJob,
  loadConfigFile,
} from "../lib/config-file.js";
import { classifyItems, needsGuideFetch, needsPracticeFetch } from "../lib/classify.js";
import { matchAllClusters, loadPlaces } from "../lib/clusters.js";
import { applyPlaceFills, fillMissingPlaces } from "../lib/place-fill.js";
import { loadMetadataJson } from "../lib/metadata.js";
import { purposeToMode } from "../lib/fetch/photokit.js";
import { StubFetchBackend } from "../lib/fetch/stub.js";
import { MemoryGuideSink, ManifestGuideSink } from "../lib/guide-sink.js";
import {
  resolveConfig,
  runGuidePipeline,
  runPracticePipeline,
} from "../lib/pipeline.js";
import { sharedScan, prepareJobScan } from "../lib/scan.js";
import { MemoryAlbumBackend } from "../lib/albums.js";
import {
  DEFAULT_GUIDE_EXCLUDED_ALBUMS,
  DEFAULT_PRACTICE_EXCLUDED_ALBUMS,
} from "../lib/types.js";
import type { PhotoItem } from "../lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = HERE.includes("/dist/test")
  ? join(HERE, "..", "..")
  : join(HERE, "..");
const FIXTURE = join(PLUGIN_ROOT, "test", "fixtures", "photos-basic.json");
const PLACES = join(PLUGIN_ROOT, "examples", "places.example.json");
const CONFIG_EX = join(PLUGIN_ROOT, "examples", "config.example.json");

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

describe("practice vs guide config defaults", () => {
  it("example config excludes Projects from practice, not guide", () => {
    const file = loadConfigFile(CONFIG_EX);
    assert.deepEqual(excludedAlbumsForJob(file, "practice"), [
      "Rigs",
      "Projects",
    ]);
    assert.deepEqual(excludedAlbumsForJob(file, "guide"), ["Rigs"]);
    assert.deepEqual(DEFAULT_PRACTICE_EXCLUDED_ALBUMS, ["Rigs", "Projects"]);
    assert.deepEqual(DEFAULT_GUIDE_EXCLUDED_ALBUMS, ["Rigs"]);
  });

  it("applyConfigFile resolves per-job excluded albums", () => {
    const base = resolveConfig(
      {
        places_path: PLACES,
        state_path: "/tmp/s.json",
        review_queue_path: "/tmp/r.json",
      },
      "practice",
    );
    const file = loadConfigFile(CONFIG_EX);
    const practice = applyConfigFile(base, file, "practice");
    const guide = applyConfigFile({ ...base, job: "guide" }, file, "guide");
    assert.ok(practice.excluded_albums.includes("Projects"));
    assert.ok(!guide.excluded_albums.includes("Projects"));
  });
});

describe("shared scan + per-job classify", () => {
  it("sharedScan dedupes once; jobs classify with different exclusions", () => {
    const shared = sharedScan(FIXTURE, {
      places_path: PLACES,
      neighbor_window_min: 30,
      neighbor_max_separation_m: 300,
      onesided_window_min: 15,
      session_window_min: 90,
      board_album: "Board",
    });
    assert.ok(shared.deduped.items.length > 0);

    const practiceCfg = resolveConfig(
      {
        places_path: PLACES,
        state_path: join(mkdtempSync(join(tmpdir(), "ci-sc-")), "p.json"),
        review_queue_path: join(tmpdir(), "r-p.json"),
        excluded_albums: ["Rigs", "Projects"],
        job: "practice",
      },
      "practice",
    );
    const guideCfg = resolveConfig(
      {
        places_path: PLACES,
        state_path: join(mkdtempSync(join(tmpdir(), "ci-sc-")), "g.json"),
        review_queue_path: join(tmpdir(), "r-g.json"),
        excluded_albums: ["Rigs"],
        job: "guide",
      },
      "guide",
    );

    const pScan = prepareJobScan(FIXTURE, practiceCfg);
    const gScan = prepareJobScan(FIXTURE, guideCfg);
    assert.ok(pScan.classifications.some((c) => c.category === "session_video"));
    assert.ok(
      gScan.classifications.some(
        (c) =>
          c.category === "guide_photo" || c.category === "conditions_photo",
      ),
    );
  });

  it("Projects album excluded from practice classify, kept for guide", () => {
    const items = [
      item({
        uuid: "proj-boulder",
        filename: "IMG_9000.HEIC",
        date: "2024-06-01T12:00:00Z",
        albums: ["Projects"],
        labels: ["Bouldering"],
        latitude: 40.0,
        longitude: -75.0,
        type: "public.jpeg",
      }),
    ];
    const places = loadPlaces(PLACES);
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, places);
    assert.ok(matches[0]?.cluster, "fixture coords land in Example Crag North");
    const practice = classifyItems(filled, matches, {
      excludedAlbums: ["Rigs", "Projects"],
    });
    const guide = classifyItems(filled, matches, {
      excludedAlbums: ["Rigs"],
    });
    assert.equal(practice[0].category, "ignore");
    assert.equal(guide[0].category, "guide_photo");
    assert.ok(guide[0].destinations.includes("guide"));
  });
});

describe("fetch purposes", () => {
  it("practice uses video720; guide uses image mode", () => {
    assert.equal(purposeToMode("practice"), "video720");
    assert.equal(purposeToMode("downscale"), "image");
    assert.equal(purposeToMode("meter_read"), "image");
  });

  it("needsPracticeFetch vs needsGuideFetch split destinations", () => {
    const items = loadMetadataJson(FIXTURE);
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, loadPlaces(PLACES));
    const classifications = classifyItems(filled, matches, {
      excludedAlbums: ["Rigs"],
    });
    const practiceUuids = classifications.filter(needsPracticeFetch).map((c) => c.uuid);
    const guideUuids = classifications.filter(needsGuideFetch).map((c) => c.uuid);
    assert.ok(practiceUuids.includes("vid-sends-1"));
    assert.ok(!guideUuids.includes("vid-sends-1"));
    assert.ok(
      classifications.some(
        (c) =>
          needsGuideFetch(c) &&
          (c.category === "guide_photo" || c.category === "conditions_photo"),
      ),
    );
  });
});

describe("guide sink + no default CSV", () => {
  it("ManifestGuideSink writes JSONL and handoff deletes preview path tracking", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-man-"));
    const manifest = join(dir, "guide.jsonl");
    const sink = new ManifestGuideSink(manifest);
    const preview = join(dir, "u1.jpg");
    writeFileSync(preview, "x");
    const result = await sink.handoff([
      {
        uuid: "u1",
        kind: "guide_photo",
        date: "2024-06-01T12:00:00Z",
        place_name: "Example Crag North",
        preview_path: preview,
      },
    ]);
    assert.ok(result.ok);
    assert.deepEqual(result.handed_off, ["u1"]);
    const line = readFileSync(manifest, "utf8").trim();
    const parsed = JSON.parse(line);
    assert.equal(parsed.uuid, "u1");
    assert.equal(parsed.kind, "guide_photo");
    assert.equal(parsed.place_name, "Example Crag North");
  });

  it("guide pipeline does not write conditions.csv unless enabled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-nocsv-"));
    const csv = join(dir, "conditions.csv");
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
        review_queue_path: join(dir, "review-guide.json"),
        conditions_csv_path: csv,
        write_conditions_csv: false,
        dry_run: true,
        job: "guide",
      },
      "guide",
    );
    await runGuidePipeline(FIXTURE, config, {
      fetch: new PathFetch(),
      guideSink: new MemoryGuideSink(),
      ocrExtract: async () => "36%",
      skipStateWrite: true,
    });
    assert.equal(existsSync(csv), false);
  });

  it("practice and guide keep independent state files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-indep-"));
    const practiceState = join(dir, "state-practice.json");
    const guideState = join(dir, "state-guide.json");
    class PathFetch extends StubFetchBackend {
      async fetchOriginal(req: { uuid: string; purpose: string }) {
        const ext = req.purpose === "practice" ? ".mp4" : ".jpg";
        const path = join(dir, `${req.uuid}${ext}`);
        writeFileSync(path, "x");
        return { uuid: req.uuid, path, stub: false };
      }
    }
    const bin = join(dir, "practice-import");
    writeFileSync(bin, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    process.env.CLIMBING_IMPORT_PRACTICE_BIN = bin;
    process.env.INFISICAL_CLIENT_ID = "test-id";
    process.env.INFISICAL_CLIENT_SECRET = "test-secret";

    const practiceCfg = resolveConfig({
      places_path: PLACES,
      state_path: practiceState,
      review_queue_path: join(dir, "rp.json"),
      dry_run: false,
      live_practice: true,
      job: "practice",
    });
    await runPracticePipeline(FIXTURE, practiceCfg, {
      fetch: new PathFetch(),
      albums: new MemoryAlbumBackend(),
      preferMemoryAlbums: true,
    });

    const guideCfg = resolveConfig(
      {
        places_path: PLACES,
        state_path: guideState,
        review_queue_path: join(dir, "rg.json"),
        dry_run: false,
        job: "guide",
      },
      "guide",
    );
    await runGuidePipeline(FIXTURE, guideCfg, {
      fetch: new PathFetch(),
      guideSink: new MemoryGuideSink(),
      ocrExtract: async () => "36%",
    });

    assert.ok(existsSync(practiceState));
    assert.ok(existsSync(guideState));
    const p = JSON.parse(readFileSync(practiceState, "utf8"));
    const g = JSON.parse(readFileSync(guideState, "utf8"));
    assert.ok(p.processed_uuids.length > 0);
    assert.ok(g.processed_uuids.length > 0);
    delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    delete process.env.INFISICAL_CLIENT_ID;
    delete process.env.INFISICAL_CLIENT_SECRET;
  });
});
