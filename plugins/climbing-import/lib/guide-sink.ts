/**
 * Guide handoff sink. Real Guide API upload is a follow-up; for now we write a
 * JSONL manifest (uuid, kind, date, place name, downsized JPEG path) and the
 * caller deletes preview files after a successful handoff.
 */

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type GuideItemKind = "guide_photo" | "conditions_photo";

export interface GuideManifestEntry {
  uuid: string;
  kind: GuideItemKind;
  date: string;
  place_name: string;
  /** Downsized JPEG from PhotoKit `image --max` (never originals). */
  preview_path: string;
}

export interface GuideHandoffResult {
  ok: boolean;
  detail: string;
  /** UUIDs accepted by the sink (safe to delete previews + mark processed). */
  handed_off: string[];
}

export interface GuideSink {
  readonly name: string;
  handoff(entries: GuideManifestEntry[]): Promise<GuideHandoffResult>;
}

/**
 * Appends one JSON object per line to a manifest file. A future Guide upload
 * adapter can replace this once the Guide API is confirmed.
 */
export class ManifestGuideSink implements GuideSink {
  readonly name = "manifest";
  constructor(private readonly manifestPath: string) {}

  async handoff(entries: GuideManifestEntry[]): Promise<GuideHandoffResult> {
    if (!entries.length) {
      return { ok: true, detail: "no guide entries", handed_off: [] };
    }
    mkdirSync(dirname(this.manifestPath), { recursive: true });
    const lines = entries.map((e) => JSON.stringify(e));
    appendFileSync(this.manifestPath, `${lines.join("\n")}\n`);
    return {
      ok: true,
      detail: `wrote ${entries.length} line(s) → ${this.manifestPath}`,
      handed_off: entries.map((e) => e.uuid),
    };
  }
}

/** Test double that records entries without touching disk. */
export class MemoryGuideSink implements GuideSink {
  readonly name = "memory";
  readonly entries: GuideManifestEntry[] = [];
  failNext = false;

  async handoff(entries: GuideManifestEntry[]): Promise<GuideHandoffResult> {
    if (this.failNext) {
      this.failNext = false;
      return { ok: false, detail: "memory sink forced failure", handed_off: [] };
    }
    this.entries.push(...entries);
    return {
      ok: true,
      detail: `memory accepted ${entries.length}`,
      handed_off: entries.map((e) => e.uuid),
    };
  }
}

/** Truncate/create an empty manifest (tests / reset). */
export function resetManifest(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
}
