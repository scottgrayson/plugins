import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  classifyItems,
  isOlderThanMaxAge,
} from "../lib/classify.js";
import { matchAllClusters, loadPlaces } from "../lib/clusters.js";
import { applyPlaceFills, fillMissingPlaces } from "../lib/place-fill.js";
import {
  buildPracticeArgv,
  DEFAULT_PRACTICE_ACTIVITY,
  parsePracticeImportSummary,
  practiceSessionBaseName,
  practiceSessionDisplayName,
  sessionToPracticeArgs,
} from "../lib/practice.js";
import {
  resolveConfig,
  runPracticePipeline,
} from "../lib/pipeline.js";
import { StubFetchBackend } from "../lib/fetch/stub.js";
import {
  clearPendingAlbumUuids,
  emptyState,
  expireRetainedExports,
  loadState,
  mergePendingAlbumUuids,
  recordPracticeHandoff,
  saveState,
  upsertRetainedExports,
} from "../lib/state.js";
import type { AlbumAddResult, AlbumBackend, EnsureAlbumResult } from "../lib/albums.js";
import type { PhotoItem, SessionGroup } from "../lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = HERE.includes("/dist/test")
  ? join(HERE, "..", "..")
  : join(HERE, "..");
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

describe("1 activity = bouldering + indoor/outdoor tag", () => {
  it("sessionToPracticeArgs uses bouldering and environment tag", () => {
    const session: SessionGroup = {
      id: "2024-12-01::Black Pocket",
      name: "Black Pocket 2024-12-01",
      date: "2024-12-01",
      location: "Black Pocket",
      environment: "outdoor",
      item_uuids: ["a", "b"],
      tags: ["session"],
    };
    const args = sessionToPracticeArgs(session, ["/tmp/a.mp4", "/tmp/b.mp4"], true);
    assert.equal(args.activity, DEFAULT_PRACTICE_ACTIVITY);
    assert.equal(args.activity, "bouldering");
    assert.ok(args.tags.includes("outdoor"));
    assert.ok(!args.tags.includes("outdoor-climbing"));
    const argv = buildPracticeArgv(args);
    assert.ok(argv.includes("bouldering"));
    assert.equal(argv[argv.indexOf("--activity") + 1], "bouldering");
  });

  it("practice_activity config is honored", () => {
    const session: SessionGroup = {
      id: "s",
      name: "X",
      date: "2024-12-01",
      location: "Gym",
      environment: "indoor",
      item_uuids: ["a"],
      tags: [],
    };
    const args = sessionToPracticeArgs(session, ["/tmp/a.mp4"], true, "bouldering");
    assert.equal(args.activity, "bouldering");
    assert.ok(args.tags.includes("indoor"));
  });
});

describe("3 practice-import multi-video naming", () => {
  it("base name is Place date; display is Place date (i/n)", () => {
    const session: SessionGroup = {
      id: "2024-12-01::Black Pocket",
      name: "ignored",
      date: "2024-12-01",
      location: "Black Pocket",
      environment: "outdoor",
      item_uuids: ["1", "2", "3"],
      tags: [],
    };
    assert.equal(practiceSessionBaseName(session), "Black Pocket 2024-12-01");
    assert.equal(
      practiceSessionDisplayName("Black Pocket 2024-12-01", 0, 10),
      "Black Pocket 2024-12-01 (1/10)",
    );
    assert.equal(
      practiceSessionDisplayName("Black Pocket 2024-12-01", 9, 10),
      "Black Pocket 2024-12-01 (10/10)",
    );
  });
});

describe("4 practice-import JSON summary", () => {
  it("parses session ids and clip counts", () => {
    const summary = parsePracticeImportSummary(
      JSON.stringify({
        dry_run: false,
        training_clips: [],
        sessions: [
          {
            video: "/tmp/a.mp4",
            session_id: "import-aaa",
            name: "Black Pocket 2024-12-01 (1/2)",
            date: "2024-12-01",
            attempts: [{}, {}, {}],
          },
          {
            video: "/tmp/b.mp4",
            session_id: "import-bbb",
            name: "Black Pocket 2024-12-01 (2/2)",
            date: "2024-12-01",
            attempts: [{}, {}],
          },
        ],
      }),
    );
    assert.ok(summary);
    assert.deepEqual(
      summary!.sessions.map((s) => s.session_id),
      ["import-aaa", "import-bbb"],
    );
    assert.deepEqual(
      summary!.sessions.map((s) => s.clip_count),
      [3, 2],
    );
  });

  it("records handoff on state", () => {
    let state = emptyState();
    state = recordPracticeHandoff(state, {
      plugin_session_id: "s1",
      at: "2024-12-04T12:00:00.000Z",
      practice_session_ids: ["p1"],
      clip_counts: [7],
      names: ["Black Pocket 2024-12-01 (1/1)"],
      ok: true,
      detail: "ok",
    });
    assert.equal(state.practice_handoffs.length, 1);
    assert.equal(state.practice_handoffs[0]!.clip_counts[0], 7);
  });
});

describe("2 album errors non-fatal + pending retry", () => {
  it("merge/clear pending album uuids", () => {
    let state = emptyState();
    state = mergePendingAlbumUuids(state, ["u1", "u2"]);
    state = mergePendingAlbumUuids(state, ["u2", "u3"]);
    assert.deepEqual(state.pending_album_uuids.sort(), ["u1", "u2", "u3"]);
    state = clearPendingAlbumUuids(state, ["u2"]);
    assert.deepEqual(state.pending_album_uuids.sort(), ["u1", "u3"]);
  });

  it("practice pipeline continues when album backend fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-alb-"));
    const meta = join(dir, "meta.json");
    writeFileSync(
      meta,
      JSON.stringify([
        {
          uuid: "v1",
          original_filename: "IMG_1.MOV",
          date: "2026-11-20T14:00:00-04:00",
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
      ]),
    );
    class BoomAlbums implements AlbumBackend {
      async ensureAlbum(album: string): Promise<EnsureAlbumResult> {
        return {
          name: album,
          created: false,
          existed: false,
          ok: false,
          detail: "AppleEvent timed out (-1712)",
        };
      }
      async listAlbumUuids(): Promise<Set<string>> {
        return new Set();
      }
      async addToAlbum(_a: string, uuids: string[]): Promise<AlbumAddResult[]> {
        return uuids.map((uuid) => ({
          uuid,
          added: false,
          skipped: false,
          detail: "AppleEvent timed out (-1712)",
        }));
      }
    }
    const config = resolveConfig({
      places_path: PLACES,
      state_path: join(dir, "state.json"),
      review_queue_path: join(dir, "r.json"),
      dry_run: false,
      live_practice: false,
      job: "practice",
    });
    const result = await runPracticePipeline(meta, config, {
      fetch: new StubFetchBackend(),
      albums: new BoomAlbums(),
      skipPractice: true,
    });
    assert.ok(result.scripted.album_errors.length >= 1);
    assert.ok(
      result.scripted.pending_album_uuids.includes("v1"),
      "failed album add stays pending",
    );
    const state = loadState(join(dir, "state.json"));
    assert.ok(state.pending_album_uuids.includes("v1"));
  });
});

describe("5 retain 720p on failed live attempt", () => {
  it("expireRetainedExports drops old paths", () => {
    let state = emptyState();
    state = upsertRetainedExports(state, [
      {
        uuid: "old",
        path: "/tmp/old.mp4",
        plugin_session_id: "s",
        created_at: "2020-01-01T00:00:00.000Z",
      },
      {
        uuid: "new",
        path: "/tmp/new.mp4",
        plugin_session_id: "s",
        created_at: new Date().toISOString(),
      },
    ]);
    const { state: next, expired } = expireRetainedExports(state, 7);
    assert.equal(expired.length, 1);
    assert.equal(expired[0]!.uuid, "old");
    assert.equal(next.retained_exports.length, 1);
    assert.equal(next.retained_exports[0]!.uuid, "new");
  });

  it("failed live practice keeps export path in state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-ret-"));
    const downloads = join(dir, "dl");
    mkdirSync(downloads);
    const vidPath = join(downloads, "v1.720.mp4");
    writeFileSync(vidPath, "fake-mp4");
    const meta = join(dir, "meta.json");
    writeFileSync(
      meta,
      JSON.stringify([
        {
          uuid: "v1",
          original_filename: "IMG_1.MOV",
          date: "2026-11-20T14:00:00-04:00",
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
      ]),
    );
    const bin = join(dir, "practice-import");
    writeFileSync(
      bin,
      `#!/bin/bash\necho 'practice-import: unknown activity outdoor-climbing' >&2\nexit 1\n`,
    );
    chmodSync(bin, 0o755);
    process.env.CLIMBING_IMPORT_PRACTICE_BIN = bin;
    process.env.INFISICAL_CLIENT_ID = "id";
    process.env.INFISICAL_CLIENT_SECRET = "secret";

    class KeepFetch extends StubFetchBackend {
      async fetchOriginal(req: { uuid: string }) {
        return { uuid: req.uuid, path: vidPath, stub: false };
      }
      async deleteOriginal() {
        /* keep file so we can assert retention */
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
    const result = await runPracticePipeline(meta, config, {
      fetch: new KeepFetch(),
      skipPractice: false,
      downloadDir: downloads,
      albums: {
        async ensureAlbum(a) {
          return { name: a, created: false, existed: true, ok: true };
        },
        async listAlbumUuids() {
          return new Set();
        },
        async addToAlbum(_a, uuids) {
          return uuids.map((uuid) => ({
            uuid,
            added: true,
            skipped: false,
            detail: "added",
          }));
        },
      },
    });
    assert.equal(result.scripted.sessions_completed.length, 0);
    assert.ok(result.scripted.retained_exports.some((e) => e.uuid === "v1"));
    assert.equal(existsSync(vidPath), true);
    const state = loadState(join(dir, "state.json"));
    assert.ok(state.retained_exports.some((e) => e.path === vidPath));
    delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    delete process.env.INFISICAL_CLIENT_ID;
    delete process.env.INFISICAL_CLIENT_SECRET;
  });
});

describe("8 session max age by capture date", () => {
  it("isOlderThanMaxAge respects days", () => {
    const now = Date.parse("2024-12-04T12:00:00Z");
    assert.equal(isOlderThanMaxAge("2024-02-04T12:00:00Z", 30, now), true);
    assert.equal(isOlderThanMaxAge("2024-11-20T12:00:00Z", 30, now), false);
    assert.equal(isOlderThanMaxAge("2024-02-04T12:00:00Z", 0, now), false);
  });

  it("old climbing video → review, not session_video", () => {
    const now = Date.parse("2024-12-04T12:00:00Z");
    const items = [
      item({
        uuid: "old",
        filename: "IMG_OLD.MOV",
        date: "2024-02-04T14:00:00-04:00",
        latitude: 40.0,
        longitude: -75.0,
        albums: ["Sends"],
        labels: ["Bouldering"],
        type: "public.movie",
        original_size: 20_000_000,
        duration_s: 40,
      }),
    ];
    const filled = applyPlaceFills(items, fillMissingPlaces(items));
    const matches = matchAllClusters(filled, loadPlaces(PLACES));
    const c = classifyItems(filled, matches, {
      sessionMaxAgeDays: 30,
      nowMs: now,
    });
    assert.equal(c[0]!.category, "review");
    assert.ok(c[0]!.reasons.some((r) => /older than 30d/i.test(r)));
  });
});

describe("6 video720 export comments in helper source", () => {
  it("photokit-fetch.swift sets fileLengthLimit / bitrate target", () => {
    const src = readFileSync(
      join(PLUGIN_ROOT, "helpers", "photokit-fetch.swift"),
      "utf8",
    );
    assert.match(src, /fileLengthLimit/);
    assert.match(src, /2_000_000/);
    assert.match(src, /AVAssetExportPreset1280x720/);
  });
});

describe("7 Photos access docs mention agent Terminal denial", () => {
  it("README and install.sh document responsible process", () => {
    const readme = readFileSync(join(PLUGIN_ROOT, "README.md"), "utf8");
    const install = readFileSync(join(PLUGIN_ROOT, "scripts", "install.sh"), "utf8");
    assert.match(readme, /Grok Bot|agent-opened|responsible/i);
    assert.match(install, /Automation|control Photos/i);
    assert.match(install, /Terminal|launchd|Grok Bot/i);
  });
});
