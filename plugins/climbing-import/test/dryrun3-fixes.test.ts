import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  classifyItems,
  isClearlyNonBoulderStill,
  isVideo,
} from "../lib/classify.js";
import { matchAllClusters, loadPlaces } from "../lib/clusters.js";
import { applyPlaceFills, fillMissingPlaces } from "../lib/place-fill.js";
import { prefilterMeterCandidate } from "../lib/meter-ocr.js";
import {
  cleanupEmptyDownloadDir,
  filterPracticeClassifications,
  resolveConfig,
  resolveReviewWritePath,
  runGuidePipeline,
  runPracticePipeline,
} from "../lib/pipeline.js";
import { StubFetchBackend } from "../lib/fetch/stub.js";
import { MemoryGuideSink } from "../lib/guide-sink.js";
import type { Classification, PhotoItem } from "../lib/types.js";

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

describe("N1 pending OCR (missing image / failure)", () => {
  it("missing image → pending=true, available may be true", async () => {
    const r = await prefilterMeterCandidate("u", null, async () => "36%");
    assert.equal(r.pending, true);
    assert.equal(r.pass, false);
    assert.equal(r.available, true);
    assert.match(r.detail, /would-check|pending OCR/i);
  });

  it("OCR extractor error → pending, not demote", async () => {
    const r = await prefilterMeterCandidate("u", "/tmp/x.jpg", async () => {
      throw new Error("vision blew up");
    });
    assert.equal(r.pending, true);
    assert.equal(r.pass, false);
    assert.match(r.detail, /pending OCR/);
  });

  it("guide dry-run without images keeps conditions_photo as pending OCR", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-n1-"));
    const meta = join(dir, "meta.json");
    writeFileSync(
      meta,
      JSON.stringify([
        {
          uuid: "v",
          original_filename: "IMG_1.MOV",
          date: "2024-06-01T14:00:00-04:00",
          latitude: 40.0,
          longitude: -75.0,
          albums: ["Sends"],
          labels: ["Bouldering"],
          is_screenshot: false,
          is_screen_recording: false,
          type: "public.movie",
          original_filesize: 20_000_000,
          duration: 40,
        },
        {
          uuid: "meter-cand",
          original_filename: "IMG_2.HEIC",
          date: "2024-06-01T14:20:00-04:00",
          latitude: 40.0001,
          longitude: -75.0001,
          albums: [],
          labels: [],
          is_screenshot: false,
          is_screen_recording: false,
          type: "public.heic",
          original_filesize: 2_000_000,
        },
      ]),
    );
    const config = resolveConfig(
      {
        places_path: PLACES,
        state_path: join(dir, "state.json"),
        review_queue_path: join(dir, "r.json"),
        dry_run: true,
        job: "guide",
      },
      "guide",
    );
    const result = await runGuidePipeline(meta, config, {
      fetch: new StubFetchBackend(),
      guideSink: new MemoryGuideSink(),
      // OCR tool "available" via extract, but no image path from stub → pending
      ocrExtract: async () => "36%",
    });
    const meter = result.scripted.classifications.find(
      (c) => c.uuid === "meter-cand",
    )!;
    assert.equal(meter.category, "conditions_photo");
    assert.ok(result.scripted.guide_handoff.pending_ocr.includes("meter-cand"));
    assert.ok(
      result.scripted.meter_ocr.some(
        (m) => m.uuid === "meter-cand" && m.pending === true,
      ),
    );
    assert.ok(!result.scripted.guide_handoff.would_send.includes("meter-cand"));
  });

  it("OCR ran without meter marks → outdoor still demotes to guide_photo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-n1b-"));
    const meta = join(dir, "meta.json");
    writeFileSync(
      meta,
      JSON.stringify([
        {
          uuid: "v",
          original_filename: "IMG_1.MOV",
          date: "2024-06-01T14:00:00-04:00",
          latitude: 40.0,
          longitude: -75.0,
          albums: ["Sends"],
          labels: ["Bouldering"],
          is_screenshot: false,
          is_screen_recording: false,
          type: "public.movie",
          original_filesize: 20_000_000,
          duration: 40,
        },
        {
          uuid: "not-meter",
          original_filename: "IMG_2.HEIC",
          date: "2024-06-01T14:20:00-04:00",
          latitude: 40.0001,
          longitude: -75.0001,
          albums: [],
          labels: ["Rock"],
          is_screenshot: false,
          is_screen_recording: false,
          type: "public.heic",
          original_filesize: 2_000_000,
        },
      ]),
    );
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
        state_path: join(dir, "state.json"),
        review_queue_path: join(dir, "r.json"),
        dry_run: true,
        job: "guide",
      },
      "guide",
    );
    const result = await runGuidePipeline(meta, config, {
      fetch: new PathFetch(),
      guideSink: new MemoryGuideSink(),
      ocrExtract: async () => "just a rock face",
    });
    const c = result.scripted.classifications.find(
      (x) => x.uuid === "not-meter",
    )!;
    assert.equal(c.category, "guide_photo");
    assert.ok(!result.scripted.guide_handoff.pending_ocr.includes("not-meter"));
  });
});

describe("N2 outdoor still non-boulder label skip", () => {
  it("IMG_1253-style car engine bay is ignore, not guide", () => {
    const items = [
      item({
        uuid: "img-1253",
        filename: "IMG_1253.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        labels: ["Vehicle", "Car", "Engine"],
        type: "public.heic",
      }),
    ];
    assert.equal(isClearlyNonBoulderStill(items[0]), true);
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, loadPlaces(PLACES));
    const classifications = classifyItems(filled, matches);
    assert.equal(classifications[0].category, "ignore");
    assert.ok(
      classifications[0].reasons.some((r) => /non-boulder/i.test(r)),
    );
  });

  it("uncertain outdoor still still goes to guide (prefer capture)", () => {
    const items = [
      item({
        uuid: "maybe",
        filename: "IMG_2000.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        labels: ["Person", "Sky"],
        type: "public.heic",
      }),
    ];
    assert.equal(isClearlyNonBoulderStill(items[0]), false);
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, loadPlaces(PLACES));
    assert.equal(classifyItems(filled, matches)[0].category, "guide_photo");
  });

  it("food / document / screenshot / appliance labels skip", () => {
    for (const labels of [
      ["Food", "Meal"],
      ["Document", "Text"],
      ["Appliance", "Microwave"],
    ]) {
      const itm = item({
        uuid: `skip-${labels[0]}`,
        filename: "IMG_X.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
        labels,
        type: "public.heic",
      });
      assert.equal(isClearlyNonBoulderStill(itm), true, labels.join(","));
    }
    const shot = item({
      uuid: "ss",
      filename: "IMG_Y.PNG",
      date: "2024-06-01T12:00:00Z",
      latitude: 40.0,
      longitude: -75.0,
      labels: [],
      is_screenshot: true,
      type: "public.png",
    });
    assert.equal(isClearlyNonBoulderStill(shot), true);
  });
});

describe("N3 practice videos only", () => {
  it("filterPracticeClassifications drops stills", () => {
    const items = [
      item({
        uuid: "vid",
        filename: "IMG_1.MOV",
        date: "2024-06-01T12:00:00Z",
        type: "public.movie",
        original_size: 10_000_000,
      }),
      item({
        uuid: "still",
        filename: "IMG_2.HEIC",
        date: "2024-06-01T12:01:00Z",
        type: "public.heic",
      }),
    ];
    const classifications: Classification[] = [
      {
        uuid: "vid",
        category: "session_video",
        destinations: ["coach"],
        reasons: [],
      },
      {
        uuid: "still",
        category: "guide_photo",
        destinations: ["guide"],
        reasons: [],
      },
    ];
    const filtered = filterPracticeClassifications(items, classifications);
    assert.deepEqual(
      filtered.map((c) => c.uuid),
      ["vid"],
    );
    assert.ok(isVideo(items[0]));
  });

  it("practice pipeline report has no guide/meter stills", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-n3-"));
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: true,
      job: "practice",
    });
    const result = await runPracticePipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      skipPractice: true,
    });
    for (const c of result.scripted.classifications) {
      assert.ok(
        c.category === "session_video" ||
          c.category === "review" ||
          c.category === "ignore" ||
          c.needs_mid_frame,
        `unexpected still category in practice: ${c.uuid} ${c.category}`,
      );
      assert.notEqual(c.category, "guide_photo");
      assert.notEqual(c.category, "conditions_photo");
    }
  });
});

describe("N4 dry-run review paths", () => {
  it("resolveReviewWritePath redirects ~/.config away on dry-run", () => {
    const homeCfg = join(
      homedir(),
      ".config",
      "climbing-import",
      "review-guide.json",
    );
    const redirected = resolveReviewWritePath(homeCfg, true, "guide");
    assert.ok(redirected);
    assert.ok(!redirected!.includes(".config/climbing-import"));
    assert.ok(redirected!.startsWith("/tmp") || redirected!.includes("climbing-import-review"));
  });

  it("dry-run --out writes review under outDir only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-n4-"));
    const out = join(dir, "out");
    mkdirSync(out);
    const fakeHomeCfg = join(dir, "fake-home-config", "review-guide.json");
    mkdirSync(dirname(fakeHomeCfg), { recursive: true });
    const config = resolveConfig(
      {
        places_path: PLACES,
        state_path: join(dir, "state.json"),
        review_queue_path: fakeHomeCfg,
        dry_run: true,
        job: "guide",
      },
      "guide",
    );
    const result = await runGuidePipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      guideSink: new MemoryGuideSink(),
      ocrExtract: async () => "36%",
      outDir: out,
    });
    assert.equal(existsSync(fakeHomeCfg), false);
    assert.equal(result.scripted.review_path, join(out, "review-guide.json"));
    if (result.scripted.review.length) {
      assert.equal(existsSync(join(out, "review-guide.json")), true);
      assert.ok(readFileSync(join(out, "review-guide.json"), "utf8").length > 0);
    }
  });
});

describe("N5 compiled helpers gitignored", () => {
  it("plugin and root gitignore list photokit-fetch and ocr-vision", () => {
    const pluginGi = readFileSync(join(PLUGIN_ROOT, ".gitignore"), "utf8");
    assert.match(pluginGi, /helpers\/photokit-fetch/);
    assert.match(pluginGi, /helpers\/ocr-vision/);
    const rootGi = readFileSync(
      join(PLUGIN_ROOT, "..", "..", ".gitignore"),
      "utf8",
    );
    assert.match(rootGi, /helpers\/ocr-vision/);
  });
});

describe("N6 empty download dir cleanup", () => {
  it("cleanupEmptyDownloadDir removes empty dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-n6-"));
    cleanupEmptyDownloadDir(dir);
    assert.equal(existsSync(dir), false);
  });

  it("practice dry-run removes empty climbing-import-downloads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-n6b-"));
    const downloads = join(dir, "climbing-import-downloads");
    mkdirSync(downloads);
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: true,
      job: "practice",
    });
    await runPracticePipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      skipPractice: true,
      downloadDir: downloads,
    });
    // planned paths may leave files if fetch wrote nothing; stub leaves empty
    // unless dry-run plans video paths into the dir without creating them.
    // Empty dir should be gone; if plan paths were mkdir'd they might remain —
    // stub does not create files, so dir stays empty → removed.
    assert.equal(existsSync(downloads), false);
  });
});
