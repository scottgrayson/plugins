/**
 * SCRIPTED: Dedupe copies by fingerprint (union albums) and collapse trimmed
 * duplicates (same stem within the same minute — keep the original / largest).
 */

import { parseDateMs } from "./geo.js";
import type { PhotoItem } from "./types.js";

export interface DedupeResult {
  items: PhotoItem[];
  /** UUIDs dropped as fingerprint copies or trimmed duplicates. */
  dropped_uuids: string[];
}

/** Strip extension and optional " (1)" / trim suffixes for stem compare. */
export function fileStem(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, "");
  return base.replace(/\s*\(\d+\)$/i, "").toLowerCase();
}

/**
 * Merge fingerprint duplicates: keep one representative, union albums/labels.
 * Prefer the copy already in an excluded/session album signal (more albums).
 */
export function dedupeByFingerprint(items: PhotoItem[]): DedupeResult {
  const byFp = new Map<string, PhotoItem[]>();
  const noFp: PhotoItem[] = [];
  for (const item of items) {
    const fp = item.fingerprint?.trim();
    if (!fp) {
      noFp.push(item);
      continue;
    }
    const list = byFp.get(fp) ?? [];
    list.push(item);
    byFp.set(fp, list);
  }

  const dropped: string[] = [];
  const kept: PhotoItem[] = [...noFp];

  for (const group of byFp.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    // Prefer more albums (so a Rigs/Projects copy's albums exclude all copies).
    const sorted = [...group].sort(
      (a, b) => b.albums.length - a.albums.length || a.uuid.localeCompare(b.uuid),
    );
    const primary = { ...sorted[0] };
    const albumSet = new Set<string>();
    const labelSet = new Set<string>();
    for (const g of group) {
      for (const a of g.albums) albumSet.add(a);
      for (const l of g.labels) labelSet.add(l);
    }
    primary.albums = [...albumSet];
    primary.labels = [...labelSet];
    kept.push(primary);
    for (const g of sorted.slice(1)) dropped.push(g.uuid);
  }

  return { items: kept, dropped_uuids: dropped };
}

/**
 * Same stem (case-insensitive) within the same calendar minute → keep one
 * (prefer larger original_size, else earlier uuid).
 */
export function collapseTrimmedCopies(items: PhotoItem[]): DedupeResult {
  const groups = new Map<string, PhotoItem[]>();
  for (const item of items) {
    const stem = fileStem(item.filename);
    if (!stem) {
      const k = `uuid:${item.uuid}`;
      groups.set(k, [item]);
      continue;
    }
    const minute = Math.floor(parseDateMs(item.date) / 60_000);
    const key = `${stem}::${minute}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  const kept: PhotoItem[] = [];
  const dropped: string[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    const sorted = [...group].sort((a, b) => {
      const sa = a.original_size ?? 0;
      const sb = b.original_size ?? 0;
      if (sb !== sa) return sb - sa;
      return a.uuid.localeCompare(b.uuid);
    });
    kept.push(sorted[0]);
    for (const g of sorted.slice(1)) dropped.push(g.uuid);
  }
  return { items: kept, dropped_uuids: dropped };
}

export function dedupePipeline(items: PhotoItem[]): DedupeResult {
  const fp = dedupeByFingerprint(items);
  const trim = collapseTrimmedCopies(fp.items);
  return {
    items: trim.items,
    dropped_uuids: [...fp.dropped_uuids, ...trim.dropped_uuids],
  };
}
