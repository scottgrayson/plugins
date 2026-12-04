/**
 * Load photo metadata JSON produced by `osxphotos query --json` (or fixtures).
 * Never calls osxphotos export --download-missing.
 *
 * Real osxphotos field names:
 *   original_filename (IMG_####) — not `filename` (internal UUID name)
 *   original_filesize — not original_size
 *   imported_by[0] == "net.whatsapp.WhatsApp" for WhatsApp
 *   fingerprint, albums, hidden, intrash
 */

import { readFileSync } from "node:fs";
import type { PhotoItem } from "./types.js";

const WHATSAPP_BUNDLE = "net.whatsapp.WhatsApp";

/** Normalize loose osxphotos-ish records into PhotoItem. */
export function normalizePhotoRecord(raw: Record<string, unknown>): PhotoItem {
  const albums = asStringArray(raw.albums ?? raw.album);
  const labels = asStringArray(
    raw.labels ?? raw.label ?? raw.detected_text ?? [],
  );
  const importedBy = asStringArray(raw.imported_by);
  const sourceApp = deriveSourceApp(raw, importedBy, albums);

  // Prefer original_filename; filename from osxphotos is often an internal UUID name.
  const filename = String(
    raw.original_filename ?? raw.originalFilename ?? raw.filename ?? "",
  );

  return {
    uuid: String(raw.uuid ?? raw.UUID ?? ""),
    filename,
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
    type:
      raw.type != null
        ? String(raw.type)
        : raw.uti != null
          ? String(raw.uti)
          : null,
    original_size: asNullableNumber(
      raw.original_filesize ?? raw.original_size ?? raw.size,
    ),
    duration_s: asNullableNumber(
      raw.duration ?? raw.video_duration ?? raw.duration_s,
    ),
    source_app: sourceApp,
    fingerprint:
      raw.fingerprint != null && String(raw.fingerprint).length > 0
        ? String(raw.fingerprint)
        : null,
    photos_place_name: derivePlaceName(raw),
    hidden: Boolean(raw.hidden ?? false),
    intrash: Boolean(raw.intrash ?? raw.in_trash ?? false),
  };
}

function deriveSourceApp(
  raw: Record<string, unknown>,
  importedBy: string[],
  albums: string[],
): string | null {
  if (importedBy.some((x) => x === WHATSAPP_BUNDLE || /whatsapp/i.test(x))) {
    return "WhatsApp";
  }
  if (albums.some((a) => /whatsapp/i.test(a))) {
    return "WhatsApp";
  }
  if (raw.source_app != null) return String(raw.source_app);
  if (raw.source != null) return String(raw.source);
  if (importedBy[0]) return importedBy[0];
  return null;
}

function derivePlaceName(raw: Record<string, unknown>): string | null {
  for (const key of [
    "place_name",
    "place",
    "reverse_geocode",
    "location_name",
  ] as const) {
    const v = raw[key];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (v && typeof v === "object" && "name" in (v as object)) {
      const n = (v as { name?: unknown }).name;
      if (typeof n === "string" && n.trim()) return n.trim();
    }
  }
  return null;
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
    : raw &&
        typeof raw === "object" &&
        Array.isArray((raw as { photos?: unknown }).photos)
      ? (raw as { photos: unknown[] }).photos
      : null;
  if (!list) {
    throw new Error(
      `metadata JSON must be an array or { photos: [] }: ${path}`,
    );
  }
  return list.map((row, i) => {
    const item = normalizePhotoRecord(row as Record<string, unknown>);
    if (!item.uuid) throw new Error(`photo[${i}] missing uuid`);
    if (!item.date) throw new Error(`photo[${i}] missing date`);
    return item;
  });
}
