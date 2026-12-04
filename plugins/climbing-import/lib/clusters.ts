/**
 * SCRIPTED: Match items to user-defined place clusters from an external config file.
 * Ship only example places with fake coordinates in-repo.
 */

import { readFileSync } from "node:fs";
import { haversineM } from "./geo.js";
import type {
  ClusterMatch,
  PhotoItem,
  PlaceCluster,
  PlaceKind,
} from "./types.js";

export interface PlacesFile {
  places: PlaceCluster[];
}

export function loadPlaces(path: string): PlaceCluster[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as PlacesFile;
  if (!raw || !Array.isArray(raw.places)) {
    throw new Error(`places file missing places[]: ${path}`);
  }
  return raw.places.map(validatePlace);
}

function validatePlace(p: PlaceCluster): PlaceCluster {
  if (!p.name || typeof p.name !== "string") {
    throw new Error("place missing name");
  }
  if (typeof p.lat !== "number" || typeof p.lon !== "number") {
    throw new Error(`place ${p.name} missing lat/lon`);
  }
  if (typeof p.radius_m !== "number" || p.radius_m <= 0) {
    throw new Error(`place ${p.name} invalid radius_m`);
  }
  const kind = p.kind as PlaceKind;
  if (kind !== "outdoor" && kind !== "indoor" && kind !== "mixed") {
    throw new Error(`place ${p.name} invalid kind`);
  }
  return {
    name: p.name,
    lat: p.lat,
    lon: p.lon,
    radius_m: p.radius_m,
    kind,
    counts_as_climbing: p.counts_as_climbing,
  };
}

/** Outdoor/indoor always count; mixed only when counts_as_climbing is true. */
export function placeCountsAsClimbing(cluster: PlaceCluster | null): boolean {
  if (!cluster) return false;
  if (cluster.kind === "outdoor" || cluster.kind === "indoor") return true;
  return Boolean(cluster.counts_as_climbing);
}

/**
 * Nearest cluster within its radius. A neighbor-filled item just over 500 m from a
 * center still counts when radius_m allows it.
 */
export function matchCluster(
  lat: number | null,
  lon: number | null,
  places: PlaceCluster[],
): { cluster: PlaceCluster | null; distance_m: number | null } {
  if (lat == null || lon == null) {
    return { cluster: null, distance_m: null };
  }
  let best: { cluster: PlaceCluster; distance_m: number } | null = null;
  for (const place of places) {
    const d = haversineM(lat, lon, place.lat, place.lon);
    if (d > place.radius_m) continue;
    if (!best || d < best.distance_m) {
      best = { cluster: place, distance_m: d };
    }
  }
  return best
    ? { cluster: best.cluster, distance_m: best.distance_m }
    : { cluster: null, distance_m: null };
}

const INDOOR_CLIMBING_LABELS = new Set([
  "bouldering",
  "indoor",
  "climbing gym",
]);

const OUTDOOR_CLIMBING_LABELS = new Set([
  "rock climbing",
  "sport climbing",
  "trad climbing",
  "climbing",
]);

/**
 * Mixed clusters decide indoor vs outdoor from Board album / climbing labels —
 * not from a bare "Outdoor" label alone.
 */
export function resolveEnvironment(
  item: PhotoItem,
  cluster: PlaceCluster | null,
  boardAlbum = "Board",
): "indoor" | "outdoor" | "unknown" {
  if (!cluster) return "unknown";
  if (cluster.kind === "indoor") return "indoor";
  if (cluster.kind === "outdoor") return "outdoor";

  // mixed
  const albums = item.albums.map((a) => a.toLowerCase());
  if (albums.includes(boardAlbum.toLowerCase())) return "indoor";

  const labels = item.labels.map((l) => l.toLowerCase());
  const indoorHit = labels.some((l) => INDOOR_CLIMBING_LABELS.has(l));
  const outdoorHit = labels.some((l) => OUTDOOR_CLIMBING_LABELS.has(l));
  if (indoorHit && !outdoorHit) return "indoor";
  if (outdoorHit && !indoorHit) return "outdoor";
  if (indoorHit && outdoorHit) {
    if (labels.includes("bouldering")) return "indoor";
    return "outdoor";
  }
  // Bare "outdoor" / hiking on a mixed place does NOT set session environment.
  return "unknown";
}

export function matchAllClusters(
  items: PhotoItem[],
  places: PlaceCluster[],
  boardAlbum = "Board",
): ClusterMatch[] {
  return items.map((item) => {
    const { cluster, distance_m } = matchCluster(
      item.latitude,
      item.longitude,
      places,
    );
    return {
      uuid: item.uuid,
      cluster,
      distance_m,
      environment: resolveEnvironment(item, cluster, boardAlbum),
    };
  });
}
