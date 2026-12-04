import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { groupSessions } from "../lib/sessions.js";
import { classifyItems } from "../lib/classify.js";
import { matchAllClusters, loadPlaces, resolveEnvironment } from "../lib/clusters.js";
import { applyPlaceFills, fillMissingPlaces } from "../lib/place-fill.js";
import { loadMetadataJson } from "../lib/metadata.js";
import {
  appendConditionsCsv,
  buildConditionsRow,
  CONDITIONS_HEADER,
} from "../lib/conditions-csv.js";
import {
  filterNewUuids,
  loadState,
  markProcessed,
  saveState,
} from "../lib/state.js";
import {
  buildPracticeArgv,
  redactSecrets,
  sessionToPracticeArgs,
} from "../lib/practice.js";
import { buildReviewQueue, photosDeepLink } from "../lib/review.js";
import { MemoryAlbumBackend, sessionsAlbumCandidates } from "../lib/albums.js";
import {
  resolveConfig,
  runGuidePipeline,
  runPipeline,
  runPracticePipeline,
} from "../lib/pipeline.js";
import { StubFetchBackend } from "../lib/fetch/stub.js";
import { buildHelperArgv, PhotoKitFetchBackend } from "../lib/fetch/photokit.js";
import { MemoryGuideSink } from "../lib/guide-sink.js";
import { checkConditionsReading, dewPointC, round1 } from "../lib/dewpoint.js";
import type { PhotoItem } from "../lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = HERE.includes("/dist/test")
  ? join(HERE, "..", "..")
  : join(HERE, "..");
const FIXTURE = join(PLUGIN_ROOT, "test", "fixtures", "photos-basic.json");
const PLACES = join(PLUGIN_ROOT, "examples", "places.example.json");

describe("sessions + state + csv + practice + albums", () => {
  const items = loadMetadataJson(FIXTURE);
  const filled = applyPlaceFills(items, fillMissingPlaces(items));
  const places = loadPlaces(PLACES);
  const matches = matchAllClusters(filled, places);
  const classifications = classifyItems(filled, matches);
  const sessions = groupSessions(filled, classifications, matches);

  it("groups sessions by date + place", () => {
    assert.ok(sessions.length >= 1);
    const s = sessions.find((x) => x.location === "Example Crag North");
    assert.ok(s);
    assert.ok(s!.item_uuids.includes("vid-sends-1"));
    assert.match(s!.name, /Example Crag North/);
  });

  it("state filters processed uuids", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-state-"));
    const path = join(dir, "state.json");
    let state = loadState(path);
    assert.deepEqual(filterNewUuids(["a", "b"], state), ["a", "b"]);
    state = markProcessed(state, ["a"]);
    saveState(path, state);
    const reloaded = loadState(path);
    assert.deepEqual(filterNewUuids(["a", "b"], reloaded), ["b"]);
  });

  it("conditions csv append is idempotent on uuid", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-csv-"));
    const path = join(dir, "conditions.csv");
    const computed = round1(dewPointC(20.6, 36));
    const check = checkConditionsReading({
      air_c: 20.6,
      rh: 36,
      dew_c: computed,
    });
    const row = buildConditionsRow({
      isoTimestamp: "2024-06-01T14:10:00-04:00",
      place: "Example Crag North",
      air_c: 20.6,
      rh: 36,
      dew_c: computed,
      rock_c: 18,
      source_uuid: "photo-no-gps",
      check: check.result,
    });
    const first = appendConditionsCsv(path, [row]);
    const second = appendConditionsCsv(path, [row]);
    assert.equal(first.written, 1);
    assert.equal(second.written, 0);
    assert.equal(second.skipped, 1);
    const body = readFileSync(path, "utf8");
    assert.ok(body.startsWith(CONDITIONS_HEADER));
    assert.ok(body.includes("photo-no-gps"));
    assert.ok(body.includes("time_et"));
  });

  it("practice argv + secret redaction (write key + Infisical)", () => {
    const session = sessions[0];
    const args = sessionToPracticeArgs(session, ["/tmp/x.mov"], true);
    const argv = buildPracticeArgv(args);
    assert.ok(argv.includes("--dry-run"));
    assert.ok(argv.includes("--json"));
    assert.ok(argv.includes("--name"));
    const env = {
      PRACTICE_MCP_WRITE_KEY: "super-secret-value",
      INFISICAL_CLIENT_ID: "infisical-id-secret",
      INFISICAL_CLIENT_SECRET: "infisical-secret-value",
    };
    const red = redactSecrets(
      "key=super-secret-value PRACTICE_MCP_WRITE_KEY=super-secret-value INFISICAL_CLIENT_ID=infisical-id-secret INFISICAL_CLIENT_SECRET=infisical-secret-value",
      env,
    );
    assert.ok(!red.includes("super-secret-value"));
    assert.ok(!red.includes("infisical-id-secret"));
    assert.ok(!red.includes("infisical-secret-value"));
    assert.ok(red.includes("[REDACTED]"));
  });

  it("review queue uses photos deep link", () => {
    const review = buildReviewQueue(filled, classifications);
    assert.ok(review.some((r) => r.uuid === "screen-rec"));
    assert.equal(photosDeepLink("abc"), "photos://show?uuid=abc");
    assert.ok(review.every((r) => r.photos_ref.startsWith("photos://")));
  });

  it("Sessions album create-if-missing then idempotent add", async () => {
    const backend = new MemoryAlbumBackend();
    const ensured = await backend.ensureAlbum("Sessions");
    assert.equal(ensured.created, true);
    assert.equal(ensured.existed, false);
    const again = await backend.ensureAlbum("Sessions");
    assert.equal(again.created, false);
    assert.equal(again.existed, true);
    const uuids = sessionsAlbumCandidates(classifications);
    const first = await backend.addToAlbum("Sessions", uuids);
    const second = await backend.addToAlbum("Sessions", uuids);
    assert.ok(first.some((r) => r.added));
    assert.ok(second.every((r) => r.skipped));
  });

  it("mixed cluster environment from Board album / labels", () => {
    const mixed = places.find((p) => p.kind === "mixed")!;
    const boardItem: PhotoItem = {
      uuid: "board",
      filename: "IMG_1.HEIC",
      date: "2024-06-01T12:00:00Z",
      latitude: mixed.lat,
      longitude: mixed.lon,
      albums: ["Board"],
      labels: [],
      is_screenshot: false,
      is_screen_recording: false,
    };
    assert.equal(resolveEnvironment(boardItem, mixed, "Board"), "indoor");
    const outdoorItem: PhotoItem = {
      ...boardItem,
      uuid: "out",
      albums: [],
      labels: ["Rock Climbing"],
    };
    assert.equal(resolveEnvironment(outdoorItem, mixed, "Board"), "outdoor");
  });
});

describe("fetch backends", () => {
  it("stub returns null path", async () => {
    const stub = new StubFetchBackend();
    const r = await stub.fetchOriginal({ uuid: "x", purpose: "practice" });
    assert.equal(r.path, null);
    assert.equal(r.stub, true);
  });

  it("photokit dryPlan plans image path for meter_read", async () => {
    const backend = new PhotoKitFetchBackend({
      dryPlan: true,
      downloadDir: "/tmp/climbing-import-test",
      helperBin: "/tmp/helpers/photokit-fetch",
    });
    const r = await backend.fetchOriginal({ uuid: "u1", purpose: "meter_read" });
    assert.equal(r.path, "/tmp/climbing-import-test/u1.jpg");
    assert.equal(r.mode, "image");
    const planned = buildHelperArgv({
      uuid: "u1",
      outPath: "/tmp/d/u1.jpg",
      mode: "image",
      helperBin: "/tmp/helpers/photokit-fetch",
    });
    assert.equal(planned.bin, "/tmp/helpers/photokit-fetch");
    assert.ok(planned.argv.includes("--mode"));
    assert.ok(planned.argv.includes("image"));
  });
});

describe("runPipeline integration (scripted)", () => {
  it("practice job separates scripted vs agentic work", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-pipe-"));
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state-practice.json"),
      review_queue_path: join(dir, "review-practice.json"),
      dry_run: true,
      job: "practice",
    });
    const result = await runPracticePipeline(FIXTURE, config, {
      fetch: new StubFetchBackend(),
      albums: new MemoryAlbumBackend(),
      preferMemoryAlbums: true,
      skipPractice: true,
      skipStateWrite: true,
    });
    assert.equal(result.job, "practice");
    assert.ok(result.scripted.new_items > 0);
    assert.ok(result.scripted.classifications.length > 0);
    assert.ok(result.agentic.some((a) => a.kind === "prose_notes"));
    const reviewFile = JSON.parse(
      readFileSync(join(dir, "review-practice.json"), "utf8"),
    );
    assert.ok(Array.isArray(reviewFile.items));
  });

  it("guide job builds conditions rows + manifest without CSV by default", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-guide-"));
    const sink = new MemoryGuideSink();
    class PathFetch extends StubFetchBackend {
      async fetchOriginal(req: { uuid: string; purpose: string }) {
        const path = join(dir, `${req.uuid}.jpg`);
        writeFileSync(path, "jpeg");
        return { uuid: req.uuid, path, stub: false };
      }
    }
    const computed = round1(dewPointC(20.6, 36));
    const config = resolveConfig(
      {
        places_path: PLACES,
        state_path: join(dir, "state-guide.json"),
        review_queue_path: join(dir, "review-guide.json"),
        conditions_csv_path: join(dir, "conditions.csv"),
        write_conditions_csv: false,
        dry_run: false,
        job: "guide",
      },
      "guide",
    );
    const result = await runGuidePipeline(FIXTURE, config, {
      fetch: new PathFetch(),
      guideSink: sink,
      ocrExtract: async () => "36% 4.9C",
      meterReadings: new Map([
        [
          "photo-no-gps",
          { air_c: 20.6, rh: 36, dew_c: computed, rock_c: 18 },
        ],
      ]),
      skipStateWrite: true,
      albums: new MemoryAlbumBackend(),
    });
    assert.equal(result.job, "guide");
    assert.equal(result.scripted.conditions_rows.length, 1);
    assert.ok(result.scripted.guide_handoff.ok);
    assert.ok(sink.entries.length >= 1);
    assert.ok(
      sink.entries.every((e) => e.preview_path.endsWith(".jpg")),
    );
    assert.ok(
      !result.agentic.some(
        (a) => a.uuid === "photo-no-gps" && a.kind === "meter_read",
      ),
    );
  });

  it("second practice run with state skips processed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-pipe2-"));
    const meta = join(dir, "meta.json");
    writeFileSync(meta, readFileSync(FIXTURE));
    const bin = join(dir, "practice-import");
    writeFileSync(bin, "#!/usr/bin/env bash\nexit 0\n");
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
      review_queue_path: join(dir, "review.json"),
      dry_run: false,
      live_practice: true,
      job: "practice",
    });
    const first = await runPipeline(meta, config, {
      fetch: new PathFetch(),
      albums: new MemoryAlbumBackend(),
      preferMemoryAlbums: true,
    });
    assert.ok(first.scripted.new_items > 0);
    assert.ok(
      first.scripted.album_ensured.created || first.scripted.album_ensured.existed,
    );
    assert.ok(first.scripted.sessions_completed.length > 0);
    const second = await runPipeline(meta, config, {
      fetch: new PathFetch(),
      albums: new MemoryAlbumBackend(),
      preferMemoryAlbums: true,
    });
    assert.equal(second.scripted.new_items, 0);
    delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    delete process.env.INFISICAL_CLIENT_ID;
    delete process.env.INFISICAL_CLIENT_SECRET;
  });
});
