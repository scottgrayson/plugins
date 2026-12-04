/**
 * Album add: auto-discovered session videos + conditions photos → 'Sessions' album.
 * Create the album if missing, then add idempotently (skip ones already there).
 *
 * UNTESTED on CI for the osascript path: requires macOS Photos.
 * Prefer osascript; never export --download-missing.
 */

import { spawn } from "node:child_process";

export interface AlbumAddResult {
  uuid: string;
  added: boolean;
  skipped: boolean;
  detail: string;
}

export interface EnsureAlbumResult {
  name: string;
  created: boolean;
  existed: boolean;
  /** False when Photos/Automation failed (timeout, denied). */
  ok?: boolean;
  detail?: string;
}

export interface AlbumBackend {
  ensureAlbum(album: string): Promise<EnsureAlbumResult>;
  listAlbumUuids(album: string): Promise<Set<string>>;
  addToAlbum(album: string, uuids: string[]): Promise<AlbumAddResult[]>;
}

/** Dry-run: never mutates Photos; reports would-add only. */
export class DryRunAlbumBackend implements AlbumBackend {
  async ensureAlbum(album: string): Promise<EnsureAlbumResult> {
    return { name: album, created: false, existed: false, ok: true };
  }

  async listAlbumUuids(_album: string): Promise<Set<string>> {
    return new Set();
  }

  async addToAlbum(
    _album: string,
    uuids: string[],
  ): Promise<AlbumAddResult[]> {
    return uuids.map((uuid) => ({
      uuid,
      added: false,
      skipped: true,
      detail: "dry-run: no album write",
    }));
  }
}

/** In-memory backend for unit tests. */
export class MemoryAlbumBackend implements AlbumBackend {
  private readonly albums = new Map<string, Set<string>>();

  async ensureAlbum(album: string): Promise<EnsureAlbumResult> {
    if (this.albums.has(album)) {
      return { name: album, created: false, existed: true, ok: true };
    }
    this.albums.set(album, new Set());
    return { name: album, created: true, existed: false, ok: true };
  }

  async listAlbumUuids(album: string): Promise<Set<string>> {
    return new Set(this.albums.get(album) ?? []);
  }

  async addToAlbum(album: string, uuids: string[]): Promise<AlbumAddResult[]> {
    await this.ensureAlbum(album);
    const set = this.albums.get(album)!;
    return uuids.map((uuid) => {
      if (set.has(uuid)) {
        return {
          uuid,
          added: false,
          skipped: true,
          detail: "already in album",
        };
      }
      set.add(uuid);
      return { uuid, added: true, skipped: false, detail: "added" };
    });
  }
}

/**
 * UNTESTED live Photos backend via osascript helper.
 * helpers/add-to-album.applescript is the macOS glue (not executed in CI).
 * Creates the album when missing: tell application "Photos" to make new album …
 */
export class OsascriptAlbumBackend implements AlbumBackend {
  constructor(
    private readonly helperPath: string,
    private readonly dryPlan = false,
  ) {}

  async ensureAlbum(album: string): Promise<EnsureAlbumResult> {
    if (this.dryPlan) {
      return { name: album, created: true, existed: false, ok: true };
    }
    const out = await runCapture("osascript", [
      this.helperPath,
      "ensure",
      album,
    ]);
    if (!out.ok) {
      // Never throw — AppleEvent timeout (-1712) or busy Photos must not stop uploads.
      return {
        name: album,
        created: false,
        existed: false,
        ok: false,
        detail: out.stderr || `exit ${out.code}`,
      };
    }
    const created = /created/i.test(out.stdout);
    return {
      name: album,
      created,
      existed: !created,
      ok: true,
    };
  }

  async listAlbumUuids(album: string): Promise<Set<string>> {
    if (this.dryPlan) return new Set();
    await this.ensureAlbum(album);
    const out = await runCapture("osascript", [
      this.helperPath,
      "list",
      album,
    ]);
    if (!out.ok) return new Set();
    return new Set(
      out.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  async addToAlbum(album: string, uuids: string[]): Promise<AlbumAddResult[]> {
    const ensured = await this.ensureAlbum(album);
    if (ensured.ok === false) {
      return uuids.map((uuid) => ({
        uuid,
        added: false,
        skipped: false,
        detail: `album ensure failed: ${ensured.detail ?? "unknown"}`,
      }));
    }
    let existing: Set<string>;
    try {
      existing = await this.listAlbumUuids(album);
    } catch (err) {
      return uuids.map((uuid) => ({
        uuid,
        added: false,
        skipped: false,
        detail: `album list failed: ${err instanceof Error ? err.message : String(err)}`,
      }));
    }
    const results: AlbumAddResult[] = [];
    for (const uuid of uuids) {
      if (existing.has(uuid)) {
        results.push({
          uuid,
          added: false,
          skipped: true,
          detail: "already in album",
        });
        continue;
      }
      if (this.dryPlan) {
        results.push({
          uuid,
          added: true,
          skipped: false,
          detail: "dryPlan add",
        });
        continue;
      }
      const out = await runCapture("osascript", [
        this.helperPath,
        "add",
        album,
        uuid,
      ]);
      results.push({
        uuid,
        added: out.ok,
        skipped: false,
        detail: out.ok ? "added" : out.stderr || `exit ${out.code}`,
      });
    }
    return results;
  }
}

function runCapture(
  bin: string,
  argv: string[],
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, argv, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", (err) => {
      resolve({ ok: false, code: null, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

/**
 * UUIDs for the Sessions album: session videos destined for Practice, plus
 * OCR-confirmed meters only. Unconfirmed meter candidates (people photos) never.
 */
export function sessionsAlbumCandidates(
  classifications: {
    uuid: string;
    category: string;
    destinations?: string[];
  }[],
  ocrConfirmedMeterUuids: Iterable<string> = [],
): string[] {
  const meters = new Set(ocrConfirmedMeterUuids);
  return classifications
    .filter((c) => {
      if (
        c.category === "session_video" &&
        (c.destinations?.includes("coach") ?? true)
      ) {
        return true;
      }
      if (c.category === "conditions_photo" && meters.has(c.uuid)) {
        return true;
      }
      return false;
    })
    .map((c) => c.uuid);
}
