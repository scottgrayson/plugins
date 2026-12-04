/**
 * Shared Photos metadata scan used by both practice and guide jobs:
 * load → hidden/trash filter → fingerprint/trim dedupe → place-fill
 * (full neighbor pool) → cluster match. Classification is per-job
 * (different excluded_albums).
 */

import { matchAllClusters, loadPlaces } from "./clusters.js";
import { classifyItems, type ClassifyOptions } from "./classify.js";
import { dedupePipeline, type DedupeResult } from "./dedupe.js";
import { loadMetadataJson } from "./metadata.js";
import { applyPlaceFills, fillMissingPlaces } from "./place-fill.js";
import { filterNewUuids, loadState, type ProcessedState } from "./state.js";
import type {
  Classification,
  ClusterMatch,
  PhotoItem,
  PlaceFillResult,
  PipelineConfig,
} from "./types.js";

export interface SharedScanResult {
  allItemsRaw: PhotoItem[];
  deduped: DedupeResult;
  neighborPool: PhotoItem[];
  place_fills_all: PlaceFillResult[];
  filledAll: PhotoItem[];
  matchesAll: ClusterMatch[];
  placesPath: string;
}

export interface JobScanResult extends SharedScanResult {
  state: ProcessedState;
  newUuids: Set<string>;
  newItems: PhotoItem[];
  place_fills: PlaceFillResult[];
  filledNew: PhotoItem[];
  matches: ClusterMatch[];
  classifications: Classification[];
}

export function sharedScan(
  metadataPath: string,
  config: Pick<
    PipelineConfig,
    | "places_path"
    | "neighbor_window_min"
    | "neighbor_max_separation_m"
    | "onesided_window_min"
    | "session_window_min"
    | "board_album"
  >,
): SharedScanResult {
  const allItemsRaw = loadMetadataJson(metadataPath);
  const allVisible = allItemsRaw.filter((i) => !i.hidden && !i.intrash);
  const deduped = dedupePipeline(allVisible);
  const neighborPool = deduped.items;

  const place_fills_all = fillMissingPlaces(neighborPool, {
    neighborWindowMin: config.neighbor_window_min,
    neighborMaxSeparationM: config.neighbor_max_separation_m,
    onesidedWindowMin: config.onesided_window_min,
    sessionWindowMin: config.session_window_min,
  });

  // Apply fills onto the full set so neighbors keep GPS for clustering.
  const filledAll = applyPlaceFills(deduped.items, place_fills_all);
  const places = loadPlaces(config.places_path);
  const matchesAll = matchAllClusters(filledAll, places, config.board_album);

  return {
    allItemsRaw,
    deduped,
    neighborPool,
    place_fills_all,
    filledAll,
    matchesAll,
    placesPath: config.places_path,
  };
}

export function jobScanFromShared(
  shared: SharedScanResult,
  config: PipelineConfig,
  classifyOpts: ClassifyOptions = {},
): JobScanResult {
  const state = loadState(config.state_path);
  const newUuids = new Set(
    filterNewUuids(
      shared.deduped.items.map((i) => i.uuid),
      state,
    ),
  );
  const newItems = shared.deduped.items.filter((i) => newUuids.has(i.uuid));
  const place_fills = shared.place_fills_all.filter((f) => newUuids.has(f.uuid));
  const filledNew = applyPlaceFills(newItems, place_fills);
  const filledByUuid = new Map(filledNew.map((i) => [i.uuid, i]));
  // Prefer filled coords for new items; keep shared filledAll for neighbors.
  const filledAll = shared.filledAll.map((i) => filledByUuid.get(i.uuid) ?? i);
  const matchesAll = shared.matchesAll.map((m) => {
    if (!newUuids.has(m.uuid)) return m;
    // Rematch not needed — coords already in filledAll; keep existing match.
    return m;
  });
  const matches = matchesAll.filter((m) => newUuids.has(m.uuid));

  const classifications = classifyItems(filledNew, matches, {
    sendsAlbum: config.sends_album,
    boardAlbum: config.board_album,
    practiceAlbum: config.practice_album,
    excludedAlbums: config.excluded_albums,
    conditionsWindowMin: config.conditions_window_min,
    confidentVideoBytes: config.confident_video_bytes,
    tinyVideoBytes: config.tiny_video_bytes,
    tinyVideoSeconds: config.tiny_video_seconds,
    ...classifyOpts,
  });

  return {
    ...shared,
    filledAll,
    matchesAll,
    state,
    newUuids,
    newItems,
    place_fills,
    filledNew,
    matches,
    classifications,
  };
}

/** Full shared + per-job scan in one call. */
export function prepareJobScan(
  metadataPath: string,
  config: PipelineConfig,
  classifyOpts: ClassifyOptions = {},
): JobScanResult {
  return jobScanFromShared(sharedScan(metadataPath, config), config, classifyOpts);
}
