/**
 * SCRIPTED: Fill missing GPS from temporal neighbors and (as fallback) adjacent IMG_ numbers.
 * Never invents coordinates from place names; only copies neighbor GPS under strict rules.
 */

import { haversineM, imgSequence, minutesBetween, parseDateMs } from "./geo.js";
import type { PhotoItem, PlaceFillResult } from "./types.js";

export interface PlaceFillOptions {
  /** Max minutes to search for nearest GPS neighbor (default 30). */
  neighborWindowMin?: number;
  /** Max meters between before/after GPS neighbors (default 300). */
  neighborMaxSeparationM?: number;
  /** One-sided neighbor must be within this many minutes (default 15). */
  onesidedWindowMin?: number;
  /** IMG_ sequence fallback also requires timestamps within this session window (default 90). */
  sessionWindowMin?: number;
}

interface GpsItem {
  item: PhotoItem;
  lat: number;
  lon: number;
  ms: number;
}

function withGps(items: PhotoItem[]): GpsItem[] {
  const out: GpsItem[] = [];
  for (const item of items) {
    if (item.latitude == null || item.longitude == null) continue;
    out.push({
      item,
      lat: item.latitude,
      lon: item.longitude,
      ms: parseDateMs(item.date),
    });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

/**
 * For items missing GPS: nearest GPS neighbor within neighborWindowMin;
 * accept if before+after neighbors are <= neighborMaxSeparationM apart,
 * or a single neighbor within onesidedWindowMin.
 * Fallback: adjacent IMG_ number ONLY when timestamps are also within sessionWindowMin
 * (a next-sequence item a day later is NOT a match).
 */
export function fillMissingPlaces(
  items: PhotoItem[],
  options: PlaceFillOptions = {},
): PlaceFillResult[] {
  const neighborWindowMin = options.neighborWindowMin ?? 30;
  const neighborMaxSeparationM = options.neighborMaxSeparationM ?? 300;
  const onesidedWindowMin = options.onesidedWindowMin ?? 15;
  const sessionWindowMin = options.sessionWindowMin ?? 90;

  const gps = withGps(items);
  const byUuid = new Map(items.map((i) => [i.uuid, i]));
  const results: PlaceFillResult[] = [];

  for (const item of items) {
    if (item.latitude != null && item.longitude != null) {
      results.push({
        uuid: item.uuid,
        latitude: item.latitude,
        longitude: item.longitude,
        method: "gps_native",
        confidence: 1,
      });
      continue;
    }

    const ms = parseDateMs(item.date);
    const before = [...gps].reverse().find((g) => g.ms <= ms && g.item.uuid !== item.uuid);
    const after = gps.find((g) => g.ms >= ms && g.item.uuid !== item.uuid);

    const beforeOk =
      before && minutesBetween(item.date, before.item.date) <= neighborWindowMin
        ? before
        : undefined;
    const afterOk =
      after && minutesBetween(item.date, after.item.date) <= neighborWindowMin
        ? after
        : undefined;

    if (beforeOk && afterOk) {
      const sep = haversineM(beforeOk.lat, beforeOk.lon, afterOk.lat, afterOk.lon);
      if (sep <= neighborMaxSeparationM) {
        // Prefer the nearer-in-time neighbor's coordinates.
        const useBefore =
          minutesBetween(item.date, beforeOk.item.date) <=
          minutesBetween(item.date, afterOk.item.date);
        const chosen = useBefore ? beforeOk : afterOk;
        results.push({
          uuid: item.uuid,
          latitude: chosen.lat,
          longitude: chosen.lon,
          method: "nearest_neighbor",
          confidence: 0.85,
          neighbor_uuids: [beforeOk.item.uuid, afterOk.item.uuid],
        });
        continue;
      }
    }

    const one =
      beforeOk && minutesBetween(item.date, beforeOk.item.date) <= onesidedWindowMin
        ? beforeOk
        : afterOk && minutesBetween(item.date, afterOk.item.date) <= onesidedWindowMin
          ? afterOk
          : undefined;

    if (one) {
      results.push({
        uuid: item.uuid,
        latitude: one.lat,
        longitude: one.lon,
        method: "nearest_neighbor",
        confidence: 0.7,
        neighbor_uuids: [one.item.uuid],
      });
      continue;
    }

    // IMG_ sequence fallback — only with close timestamps.
    const seq = imgSequence(item.filename);
    if (seq != null) {
      let best: { other: PhotoItem; dist: number } | null = null;
      for (const other of items) {
        if (other.uuid === item.uuid) continue;
        if (other.latitude == null || other.longitude == null) continue;
        const otherSeq = imgSequence(other.filename);
        if (otherSeq == null) continue;
        if (Math.abs(otherSeq - seq) !== 1) continue;
        const mins = minutesBetween(item.date, other.date);
        if (mins > sessionWindowMin) continue;
        if (!best || mins < best.dist) {
          best = { other, dist: mins };
        }
      }
      if (best) {
        results.push({
          uuid: item.uuid,
          latitude: best.other.latitude,
          longitude: best.other.longitude,
          method: "img_sequence",
          confidence: 0.55,
          neighbor_uuids: [best.other.uuid],
        });
        continue;
      }
    }

    // Touch byUuid so unused-import tooling stays quiet if tree-shaken oddly.
    void byUuid;
    results.push({
      uuid: item.uuid,
      latitude: null,
      longitude: null,
      method: "none",
      confidence: 0,
    });
  }

  return results;
}

/** Apply fill results onto a copy of items. */
export function applyPlaceFills(
  items: PhotoItem[],
  fills: PlaceFillResult[],
): PhotoItem[] {
  const map = new Map(fills.map((f) => [f.uuid, f]));
  return items.map((item) => {
    const f = map.get(item.uuid);
    if (!f || f.latitude == null || f.longitude == null) return { ...item };
    return { ...item, latitude: f.latitude, longitude: f.longitude };
  });
}
