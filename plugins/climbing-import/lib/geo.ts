/** Deterministic geo helpers (haversine + time windows). */

const EARTH_RADIUS_M = 6_371_000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Great-circle distance in meters. */
export function haversineM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function parseDateMs(iso: string): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) {
    throw new Error(`invalid date: ${iso}`);
  }
  return t;
}

export function minutesBetween(aIso: string, bIso: string): number {
  return Math.abs(parseDateMs(aIso) - parseDateMs(bIso)) / 60_000;
}

/** Extract trailing IMG_#### sequence number when present. */
export function imgSequence(filename: string): number | null {
  const m = filename.match(/IMG_(\d+)/i);
  if (!m) return null;
  return Number.parseInt(m[1], 10);
}
