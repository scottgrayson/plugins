/**
 * SCRIPTED overnight pipeline (deterministic).
 * Agentic steps (meter digit vision after OCR pre-filter, prose notes, review Q&A)
 * are listed in the result for the skill/agent — not executed here.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { matchAllClusters, loadPlaces } from "./clusters.js";
import { classifyItems, needsOriginalDownload } from "./classify.js";
import { appendConditionsCsv, buildConditionsRow } from "./conditions-csv.js";
import { checkConditionsReading } from "./dewpoint.js";
import { dedupePipeline } from "./dedupe.js";
import { StubFetchBackend } from "./fetch/stub.js";
import type { MediaFetchBackend } from "./fetch/types.js";
import { loadMetadataJson } from "./metadata.js";
import { prefilterMeterCandidate, type OcrTextExtractor } from "./meter-ocr.js";
import { applyPlaceFills, fillMissingPlaces } from "./place-fill.js";
import {
  resolvePracticeBin,
  runPracticeImport,
  sessionToPracticeArgs,
} from "./practice.js";
import { buildReviewQueue, writeReviewQueue } from "./review.js";
import { groupSessions } from "./sessions.js";
import {
  filterNewUuids,
  isSessionCompleted,
  loadState,
  markProcessed,
  markSessionsCompleted,
  saveState,
  uuidsToMarkProcessed,
} from "./state.js";
import {
  MemoryAlbumBackend,
  OsascriptAlbumBackend,
  sessionsAlbumCandidates,
  type AlbumBackend,
} from "./albums.js";
import type {
  Classification,
  ConditionsReading,
  PipelineConfig,
  PlaceFillResult,
  SessionGroup,
  ReviewItem,
  PhotoItem,
  ClusterMatch,
  ConditionsRow,
} from "./types.js";
import { DEFAULT_PIPELINE_CONFIG } from "./types.js";

export interface AgenticWorkItem {
  kind: "meter_read" | "prose_notes" | "review_ask";
  uuid?: string;
  session_id?: string;
  detail: string;
}

export interface PipelineResult {
  scripted: {
    scanned: number;
    new_items: number;
    dedupe_dropped: string[];
    place_fills: PlaceFillResult[];
    classifications: Classification[];
    sessions: SessionGroup[];
    sessions_skipped: string[];
    sessions_completed: string[];
    conditions_rows: ConditionsRow[];
    review: ReviewItem[];
    album_ensured: { name: string; created: boolean; existed: boolean };
    album_adds: { uuid: string; added: boolean; skipped: boolean }[];
    practice_results: { session_id: string; ok: boolean; detail: string }[];
    downloads_planned: string[];
    meter_ocr: { uuid: string; pass: boolean; detail: string }[];
  };
  agentic: AgenticWorkItem[];
}

export interface PipelineOverrides {
  fetch?: MediaFetchBackend;
  albums?: AlbumBackend;
  meterReadings?: Map<string, ConditionsReading>;
  skipStateWrite?: boolean;
  skipPractice?: boolean;
  /** Inject OCR extractor for tests. */
  ocrExtract?: OcrTextExtractor;
  /** Force album backend selection in tests. */
  preferMemoryAlbums?: boolean;
}

export function resolveConfig(
  partial: Partial<PipelineConfig> &
    Pick<
      PipelineConfig,
      "places_path" | "state_path" | "conditions_csv_path" | "review_queue_path"
    >,
): PipelineConfig {
  return { ...DEFAULT_PIPELINE_CONFIG, ...partial };
}

function defaultAlbumBackend(preferMemory = false): AlbumBackend {
  if (preferMemory || process.env.CLIMBING_IMPORT_ALBUM_BACKEND === "memory") {
    return new MemoryAlbumBackend();
  }
  if (process.platform === "darwin") {
    const here = dirname(fileURLToPath(import.meta.url));
    // lib/ or dist/lib/
    const root = here.endsWith("lib") ? join(here, "..") : join(here, "..", "..");
    const helper = join(root, "helpers", "add-to-album.applescript");
    return new OsascriptAlbumBackend(helper);
  }
  return new MemoryAlbumBackend();
}

/**
 * Run the deterministic pipeline on metadata JSON.
 */
export async function runPipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<PipelineResult> {
  const fetchBackend = overrides.fetch ?? new StubFetchBackend();
  const albumBackend =
    overrides.albums ??
    defaultAlbumBackend(Boolean(overrides.preferMemoryAlbums));
  const meterReadings = overrides.meterReadings ?? new Map();

  const allItemsRaw = loadMetadataJson(metadataPath);
  // Drop hidden / trash before anything else.
  const allVisible = allItemsRaw.filter((i) => !i.hidden && !i.intrash);
  const deduped = dedupePipeline(allVisible);

  let state = loadState(config.state_path);
  const newUuids = new Set(
    filterNewUuids(
      deduped.items.map((i) => i.uuid),
      state,
    ),
  );
  const newItems = deduped.items.filter((i) => newUuids.has(i.uuid));

  // Place-fill neighbor pool = ALL items (including previously processed),
  // so a new no-GPS item can borrow GPS from last night's neighbors.
  const neighborPool = deduped.items;
  const place_fills = fillMissingPlaces(neighborPool, {
    neighborWindowMin: config.neighbor_window_min,
    neighborMaxSeparationM: config.neighbor_max_separation_m,
    onesidedWindowMin: config.onesided_window_min,
    sessionWindowMin: config.session_window_min,
  }).filter((f) => newUuids.has(f.uuid));

  const filledNew = applyPlaceFills(newItems, place_fills);
  // Merge filled coords back onto full set for clustering context when needed.
  const filledByUuid = new Map(filledNew.map((i) => [i.uuid, i]));
  const filledAll = deduped.items.map((i) => filledByUuid.get(i.uuid) ?? i);

  const places = loadPlaces(config.places_path);
  const matchesAll: ClusterMatch[] = matchAllClusters(
    filledAll,
    places,
    config.board_album,
  );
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
  });

  const fetchedPaths = new Map<string, string>();
  const downloads_planned: string[] = [];
  for (const c of classifications) {
    if (!needsOriginalDownload(c)) continue;
    // Session videos destined for coach need Practice fetch; review-only does not.
    if (
      c.category === "session_video" &&
      !c.destinations.includes("coach")
    ) {
      continue;
    }
    downloads_planned.push(c.uuid);
    const purpose = c.needs_mid_frame
      ? "mid_frame"
      : c.needs_meter_confirm || c.needs_meter_ocr
        ? "meter_read"
        : "practice";
    const result = await fetchBackend.fetchOriginal({ uuid: c.uuid, purpose });
    if (result.path) fetchedPaths.set(c.uuid, result.path);
  }

  // OCR pre-filter for meter candidates before agentic work.
  const meter_ocr: { uuid: string; pass: boolean; detail: string }[] = [];
  const ocrPass = new Set<string>();
  for (const c of classifications) {
    if (!c.needs_meter_ocr && !c.needs_meter_confirm) continue;
    const path = fetchedPaths.get(c.uuid) ?? null;
    const ocr = await prefilterMeterCandidate(
      c.uuid,
      path,
      overrides.ocrExtract,
    );
    meter_ocr.push({ uuid: ocr.uuid, pass: ocr.pass, detail: ocr.detail });
    if (ocr.pass) ocrPass.add(c.uuid);
    else {
      // Downgrade failed OCR meters so we don't spend agent tokens.
      c.needs_meter_confirm = false;
      c.needs_meter_ocr = false;
      if (c.category === "conditions_photo") {
        c.category = "ignore";
        c.destinations = [];
      }
      c.reasons.push("OCR pre-filter failed — skipped agentic meter read");
      const p = fetchedPaths.get(c.uuid);
      if (p) {
        await fetchBackend.deleteOriginal(p);
        fetchedPaths.delete(c.uuid);
      }
    }
  }

  const sessions = groupSessions(filledNew, classifications, matches, {
    offPlaceWindowMin: config.session_window_min,
  });

  const conditions_rows: ConditionsRow[] = [];
  const agentic: AgenticWorkItem[] = [];

  for (const c of classifications) {
    if (!c.needs_meter_confirm || !ocrPass.has(c.uuid)) continue;
    const reading = meterReadings.get(c.uuid);
    if (!reading) {
      agentic.push({
        kind: "meter_read",
        uuid: c.uuid,
        detail:
          "AGENTIC: OCR pre-filter passed — read meter digits (air_c, rh, dew_c, optional rock_c) with vision; then dew check",
      });
      continue;
    }
    const check = checkConditionsReading(reading, {
      toleranceC: config.dew_tolerance_c,
      rockMinC: config.rock_temp_min_c,
      rockMaxC: config.rock_temp_max_c,
    });
    const item = filledNew.find((i) => i.uuid === c.uuid)!;
    const match = matches.find((m) => m.uuid === c.uuid);
    conditions_rows.push(
      buildConditionsRow({
        isoTimestamp: item.date,
        place: match?.cluster?.name ?? "unknown",
        air_c: reading.air_c,
        rh: reading.rh,
        dew_c: reading.dew_c,
        rock_c: reading.rock_c,
        source_uuid: c.uuid,
        check: check.result,
      }),
    );
  }

  if (conditions_rows.length) {
    appendConditionsCsv(config.conditions_csv_path, conditions_rows);
  }

  for (const session of sessions) {
    if (isSessionCompleted(state, session.id)) continue;
    agentic.push({
      kind: "prose_notes",
      session_id: session.id,
      detail:
        "AGENTIC: write short prose note bullets for this session after Practice clipping",
    });
  }

  const review = buildReviewQueue(filledNew, classifications);
  for (const r of review) {
    agentic.push({
      kind: "review_ask",
      uuid: r.uuid,
      detail: `AGENTIC: ask the owner about review item one at a time — ${r.reason}`,
    });
  }
  writeReviewQueue(config.review_queue_path, review);

  const album_ensured = await albumBackend.ensureAlbum(config.sessions_album);
  const albumUuids = sessionsAlbumCandidates(classifications);
  const album_adds = await albumBackend.addToAlbum(
    config.sessions_album,
    albumUuids,
  );

  const practice_results: {
    session_id: string;
    ok: boolean;
    detail: string;
  }[] = [];
  const sessions_skipped: string[] = [];
  const sessions_completed: string[] = [];
  const practiceBin = resolvePracticeBin(
    process.env.CLIMBING_IMPORT_PRACTICE_BIN,
  );
  const live = config.live_practice && !config.dry_run;

  if (!overrides.skipPractice) {
    for (const session of sessions) {
      if (isSessionCompleted(state, session.id)) {
        sessions_skipped.push(session.id);
        continue;
      }
      const videoPaths = session.item_uuids
        .filter(
          (u) =>
            classifications.find((c) => c.uuid === u)?.category ===
            "session_video",
        )
        .map((u) => fetchedPaths.get(u))
        .filter((p): p is string => Boolean(p));

      const args = sessionToPracticeArgs(session, videoPaths, !live);
      const result = await runPracticeImport({
        ...args,
        dryRun: !live,
        bin: practiceBin,
      });

      // ONLY exit 0 completes a session — missing binary (null exit) must NOT.
      const treatComplete = result.exitCode === 0;
      practice_results.push({
        session_id: session.id,
        ok: treatComplete,
        detail: treatComplete
          ? live
            ? "practice-import ok"
            : "dry-run ok"
          : redactLen(
              result.stderr ||
                `practice-import failed (exit ${String(result.exitCode)})`,
            ),
      });
      if (treatComplete) {
        sessions_completed.push(session.id);
        // Delete downloaded proxies after successful clipping handoff.
        for (const p of videoPaths) {
          await fetchBackend.deleteOriginal(p);
          for (const [u, path] of fetchedPaths) {
            if (path === p) fetchedPaths.delete(u);
          }
        }
      }
    }
  }

  if (!overrides.skipStateWrite && !config.dry_run) {
    if (sessions_completed.length) {
      state = markSessionsCompleted(state, sessions_completed);
    }
    const toMark = uuidsToMarkProcessed({
      itemUuids: filledNew.map((i) => i.uuid),
      classifications,
      sessions,
      completedSessionIds: [...state.completed_session_ids],
    });
    // Also mark non-session items and OCR-failed meters, etc.
    state = markProcessed(state, toMark);
    // Mark deduped-away uuids so we don't revisit copies.
    state = markProcessed(state, deduped.dropped_uuids);
    saveState(config.state_path, state);
  }

  // Cleanup any leftover fetches (meter images kept only if agentic still needs them).
  for (const [uuid, path] of [...fetchedPaths]) {
    const c = classifications.find((x) => x.uuid === uuid);
    if (c?.needs_meter_confirm && ocrPass.has(uuid) && !meterReadings.has(uuid)) {
      continue; // leave for agentic
    }
    if (c?.needs_mid_frame) continue;
    await fetchBackend.deleteOriginal(path);
    fetchedPaths.delete(uuid);
  }

  return {
    scripted: {
      scanned: allItemsRaw.length,
      new_items: filledNew.length,
      dedupe_dropped: deduped.dropped_uuids,
      place_fills,
      classifications,
      sessions,
      sessions_skipped,
      sessions_completed,
      conditions_rows,
      review,
      album_ensured,
      album_adds,
      practice_results,
      downloads_planned,
      meter_ocr,
    },
    agentic,
  };
}

function redactLen(s: string): string {
  return s
    .replace(/PRACTICE_MCP_WRITE_KEY=\S+/g, "PRACTICE_MCP_WRITE_KEY=[REDACTED]")
    .replace(/INFISICAL_CLIENT_ID=\S+/g, "INFISICAL_CLIENT_ID=[REDACTED]")
    .replace(
      /INFISICAL_CLIENT_SECRET=\S+/g,
      "INFISICAL_CLIENT_SECRET=[REDACTED]",
    )
    .slice(0, 200);
}

/** Pure scripted classification path for unit tests. */
export function scriptedClassifyOnly(
  items: PhotoItem[],
  placesPath: string,
  boardAlbum = "Board",
): {
  fills: PlaceFillResult[];
  filled: PhotoItem[];
  matches: ClusterMatch[];
  classifications: Classification[];
  sessions: SessionGroup[];
} {
  const deduped = dedupePipeline(items);
  const fills = fillMissingPlaces(deduped.items);
  const filled = applyPlaceFills(deduped.items, fills);
  const places = loadPlaces(placesPath);
  const matches = matchAllClusters(filled, places, boardAlbum);
  const classifications = classifyItems(filled, matches);
  const sessions = groupSessions(filled, classifications, matches);
  return { fills, filled, matches, classifications, sessions };
}
