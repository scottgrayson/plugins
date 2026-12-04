/**
 * Album add: auto-discovered session videos + conditions photos → 'Sessions' album.
 * Idempotent; skip ones already there.
 *
 * UNTESTED on CI: requires macOS Photos + osascript/osxphotos.
 * Prefer osxphotos album CLI or osascript; never export --download-missing.
 */

import { spawn } from "node:child_process";

export interface AlbumAddResult {
  uuid: string;
  added: boolean;
  skipped: boolean;
  detail: string;
}

export interface AlbumBackend {
  listAlbumUuids(album: string): Promise<Set<string>>;
  addToAlbum(album: string, uuids: string[]): Promise<AlbumAddResult[]>;
}

/** In-memory backend for unit tests. */
export class MemoryAlbumBackend implements AlbumBackend {
  private readonly albums = new Map<string, Set<string>>();

  async listAlbumUuids(album: string): Promise<Set<string>> {
    return new Set(this.albums.get(album) ?? []);
  }

  async addToAlbum(album: string, uuids: string[]): Promise<AlbumAddResult[]> {
    let set = this.albums.get(album);
    if (!set) {
      set = new Set();
      this.albums.set(album, set);
    }
    return uuids.map((uuid) => {
      if (set!.has(uuid)) {
        return {
          uuid,
          added: false,
          skipped: true,
          detail: "already in album",
        };
      }
      set!.add(uuid);
      return { uuid, added: true, skipped: false, detail: "added" };
    });
  }
}

/**
 * UNTESTED live Photos backend via osascript helper.
 * helpers/add-to-album.applescript is the macOS glue (not executed in CI).
 */
export class OsascriptAlbumBackend implements AlbumBackend {
  constructor(
    private readonly helperPath: string,
    private readonly dryPlan = false,
  ) {}

  async listAlbumUuids(album: string): Promise<Set<string>> {
    if (this.dryPlan) return new Set();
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
    const existing = await this.listAlbumUuids(album);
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

/** UUIDs that should land in Sessions: session videos + conditions photos. */
export function sessionsAlbumCandidates(
  classifications: { uuid: string; category: string }[],
): string[] {
  return classifications
    .filter(
      (c) => c.category === "session_video" || c.category === "conditions_photo",
    )
    .map((c) => c.uuid);
}
