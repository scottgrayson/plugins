/**
 * Load photo metadata JSON produced by `osxphotos query --json` (or fixtures).
 * Never calls osxphotos export --download-missing.
 */

import { readFileSync } from "node:fs";
import type { PhotoItem } from "./types.js";

/** Normalize loose osxphotos-ish records into PhotoItem. */
export function normalizePhotoRecord(raw: Record<string, unknown>): PhotoItem {
  const albums = asStringArray(raw.albums ?? raw.album);
  const labels = asStringArray(
    raw.labels ?? raw.label ?? raw.detected_text ?? [],
  );
  return {
    uuid: String(raw.uuid ?? raw.UUID ?? ""),
    filename: String(raw.filename ?? raw.original_filename ?? ""),
    date: String(raw.date ?? raw.created ?? raw.datetime ?? ""),
    latitude: asNullableNumber(raw.latitude ?? raw.lat),
    longitude: asNullableNumber(raw.longitude ?? raw.lon ?? raw.lng),
    albums,
    labels,
    is_screenshot: Boolean(raw.is_screenshot ?? raw.screenshot ?? false),
    is_screen_recording: Boolean(
      raw.is_screen_recording ?? raw.screen_recording ?? false,
    ),
    uti: raw.uti != null ? String(raw.uti) : null,
    type: raw.type != null ? String(raw.type) : raw.uti != null ? String(raw.uti) : null,
    original_size: asNullableNumber(raw.original_size ?? raw.size),
    source_app:
      raw.source_app != null
        ? String(raw.source_app)
        : raw.source != null
          ? String(raw.source)
          : null,
  };
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (v == null || v === "") return [];
  return [String(v)];
}

function asNullableNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function loadMetadataJson(path: string): PhotoItem[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { photos?: unknown }).photos)
      ? (raw as { photos: unknown[] }).photos
      : null;
  if (!list) {
    throw new Error(`metadata JSON must be an array or { photos: [] }: ${path}`);
  }
  return list.map((row, i) => {
    const item = normalizePhotoRecord(row as Record<string, unknown>);
    if (!item.uuid) throw new Error(`photo[${i}] missing uuid`);
    if (!item.date) throw new Error(`photo[${i}] missing date`);
    return item;
  });
}
