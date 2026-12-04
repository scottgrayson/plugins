import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  acquireLock,
  LockBusyError,
} from "../lib/lock.js";
import {
  emptyState,
  isSessionCompleted,
  loadState,
  markProcessed,
  markSessionsCompleted,
  saveState,
  uuidsToMarkProcessed,
} from "../lib/state.js";
import { defaultPracticeBin } from "../lib/practice.js";
import { MemoryAlbumBackend } from "../lib/albums.js";

describe("lock", () => {
  it("acquire exclusive lock; second acquire fails; release frees", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-lock-"));
    const lockDir = join(dir, "run.lock");
    const first = acquireLock(lockDir, process.pid);
    assert.throws(() => acquireLock(lockDir, process.pid + 1), LockBusyError);
    first.release();
    const second = acquireLock(lockDir, process.pid);
    second.release();
  });

  it("clears stale lock when holder pid is dead", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-stale-"));
    const lockDir = join(dir, "run.lock");
    // Simulate a crashed run: lock dir + dead pid (no release).
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, "pid"), "99999999\n");
    const next = acquireLock(lockDir, process.pid);
    next.release();
  });
});

describe("state resume (partial sessions)", () => {
  it("migrates v1 → v4 and tracks completed sessions", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-state2-"));
    const path = join(dir, "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        processed_uuids: ["a"],
        updated_at: "2024-01-01T00:00:00.000Z",
      }),
    );
    let state = loadState(path);
    assert.equal(state.version, 4);
    assert.deepEqual(state.processed_uuids, ["a"]);
    assert.deepEqual(state.processed_fingerprints, []);
    assert.deepEqual(state.completed_session_ids, []);
    assert.deepEqual(state.pending_album_uuids, []);
    state = markSessionsCompleted(state, ["2024-06-01::Example"]);
    saveState(path, state);
    const reloaded = loadState(path);
    assert.ok(isSessionCompleted(reloaded, "2024-06-01::Example"));
  });

  it("uuidsToMarkProcessed waits on session completion for videos", () => {
    const marked = uuidsToMarkProcessed({
      itemUuids: ["vid", "photo", "ignore"],
      classifications: [
        { uuid: "vid", category: "session_video" },
        { uuid: "photo", category: "conditions_photo" },
        { uuid: "ignore", category: "ignore" },
      ],
      sessions: [{ id: "s1", item_uuids: ["vid", "photo"] }],
      completedSessionIds: [],
    });
    assert.deepEqual(marked.sort(), ["ignore", "photo"]);

    const after = uuidsToMarkProcessed({
      itemUuids: ["vid", "photo", "ignore"],
      classifications: [
        { uuid: "vid", category: "session_video" },
        { uuid: "photo", category: "conditions_photo" },
        { uuid: "ignore", category: "ignore" },
      ],
      sessions: [{ id: "s1", item_uuids: ["vid", "photo"] }],
      completedSessionIds: ["s1"],
    });
    assert.deepEqual(after.sort(), ["ignore", "photo", "vid"]);
  });

  it("emptyState starts clean", () => {
    const s = emptyState();
    assert.equal(s.version, 4);
    assert.deepEqual(s.processed_uuids, []);
    assert.deepEqual(s.processed_fingerprints, []);
    assert.deepEqual(s.retained_exports, []);
    assert.deepEqual(markProcessed(s, ["x"]).processed_uuids, ["x"]);
  });
});

describe("practice default bin + album ensure", () => {
  it("defaultPracticeBin points under ~/.local/share/climbing-import/…", () => {
    const prev = process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    delete process.env.CLIMBING_IMPORT_PRACTICE_BIN;
    const bin = defaultPracticeBin();
    assert.match(bin, /\.local\/share\/climbing-import\/practice-app\/tools\/practice-import\/bin\/practice-import$/);
    if (prev !== undefined) process.env.CLIMBING_IMPORT_PRACTICE_BIN = prev;
  });

  it("MemoryAlbumBackend creates Sessions then adds", async () => {
    const backend = new MemoryAlbumBackend();
    assert.deepEqual([...(await backend.listAlbumUuids("Sessions"))], []);
    const ensured = await backend.ensureAlbum("Sessions");
    assert.equal(ensured.created, true);
    const adds = await backend.addToAlbum("Sessions", ["u1", "u1"]);
    assert.equal(adds[0].added, true);
    assert.equal(adds[1].skipped, true);
  });
});
