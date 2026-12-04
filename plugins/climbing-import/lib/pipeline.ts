/**
 * SCRIPTED overnight pipelines.
 *
 * Shared: metadata scan, dedupe, place-fill, cluster match (see scan.ts).
 * Practice job: session videos → video720 → practice-import + Sessions album.
 * Guide job: guide_photo + conditions meters → image --max → Guide sink.
 *
 * Agentic steps (meter digits after OCR, prose notes, review Q&A) are listed
 * in the result — not executed here. Conditions CSV is OFF by default; Coach
 * reads conditions from Guide. Dew-point / conditions-row helpers remain.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyItems, needsGuideFetch, needsPracticeFetch } from "./classify.js";
import { appendConditionsCsv, buildConditionsRow } from "./conditions-csv.js";
import { checkConditionsReading } from "./dewpoint.js";
import { dedupePipeline } from "./dedupe.js";
import { StubFetchBackend } from "./fetch/stub.js";
import type { MediaFetchBackend } from "./fetch/types.js";
import {
  ManifestGuideSink,
  type GuideManifestEntry,
  type GuideSink,
} from "./guide-sink.js";
import { prefilterMeterCandidate, type OcrTextExtractor } from "./meter-ocr.js";
import { applyPlaceFills, fillMissingPlaces } from "./place-fill.js";
import {
  resolvePracticeBin,
  runPracticeImport,
  sessionToPracticeArgs,
} from "./practice.js";
import { buildReviewQueue, writeReviewQueue } from "./review.js";
import { prepareJobScan } from "./scan.js";
import { groupSessions } from "./sessions.js";
import {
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
import { matchAllClusters, loadPlaces } from "./clusters.js";
import type {
  Classification,
  ConditionsReading,
  ConditionsRow,
  ImportJob,
  PipelineConfig,
  PlaceFillResult,
  SessionGroup,
  ReviewItem,
  PhotoItem,
  ClusterMatch,
} from "./types.js";
import {
  DEFAULT_GUIDE_EXCLUDED_ALBUMS,
  DEFAULT_PIPELINE_CONFIG,
  DEFAULT_PRACTICE_EXCLUDED_ALBUMS,
} from "./types.js";

export interface AgenticWorkItem {
  kind: "meter_read" | "prose_notes" | "review_ask";
  uuid?: string;
  session_id?: string;
  detail: string;
}

export interface PracticePipelineResult {
  job: "practice";
  scripted: {
    scanned: number;
    new_items: number;
    dedupe_dropped: string[];
    place_fills: PlaceFillResult[];
    classifications: Classification[];
    sessions: SessionGroup[];
    sessions_skipped: string[];
    sessions_completed: string[];
    review: ReviewItem[];
    album_ensured: { name: string; created: boolean; existed: boolean };
    album_adds: { uuid: string; added: boolean; skipped: boolean }[];
    practice_results: { session_id: string; ok: boolean; detail: string }[];
    downloads_planned: string[];
  };
  agentic: AgenticWorkItem[];
}

export interface GuidePipelineResult {
  job: "guide";
  scripted: {
    scanned: number;
    new_items: number;
    dedupe_dropped: string[];
    place_fills: PlaceFillResult[];
    classifications: Classification[];
    conditions_rows: ConditionsRow[];
    guide_entries: GuideManifestEntry[];
    guide_handoff: { ok: boolean; detail: string; handed_off: string[] };
    review: ReviewItem[];
    downloads_planned: string[];
    meter_ocr: { uuid: string; pass: boolean; detail: string }[];
  };
  agentic: AgenticWorkItem[];
}

/** @deprecated Prefer PracticePipelineResult | GuidePipelineResult. */
export type PipelineResult = PracticePipelineResult | GuidePipelineResult;

export interface PipelineOverrides {
  fetch?: MediaFetchBackend;
  albums?: AlbumBackend;
  guideSink?: GuideSink;
  meterReadings?: Map<string, ConditionsReading>;
  skipStateWrite?: boolean;
  skipPractice?: boolean;
  skipGuideHandoff?: boolean;
  ocrExtract?: OcrTextExtractor;
  preferMemoryAlbums?: boolean;
}

export function resolveConfig(
  partial: Partial<PipelineConfig> &
    Pick<PipelineConfig, "places_path" | "state_path" | "review_queue_path">,
  job: ImportJob = partial.job ?? "practice",
): PipelineConfig {
  const excluded =
    partial.excluded_albums ??
    (job === "guide"
      ? [...DEFAULT_GUIDE_EXCLUDED_ALBUMS]
      : [...DEFAULT_PRACTICE_EXCLUDED_ALBUMS]);
  return {
    ...DEFAULT_PIPELINE_CONFIG,
    ...partial,
    job,
    excluded_albums: excluded,
  };
}

function defaultAlbumBackend(preferMemory = false): AlbumBackend {
  if (preferMemory || process.env.CLIMBING_IMPORT_ALBUM_BACKEND === "memory") {
    return new MemoryAlbumBackend();
  }
  if (process.platform === "darwin") {
    const here = dirname(fileURLToPath(import.meta.url));
    const root = here.endsWith("lib") ? join(here, "..") : join(here, "..", "..");
    const helper = join(root, "helpers", "add-to-album.applescript");
    return new OsascriptAlbumBackend(helper);
  }
  return new MemoryAlbumBackend();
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

function filterReviewForJob(
  items: PhotoItem[],
  classifications: Classification[],
  job: ImportJob,
): ReviewItem[] {
  const relevant = new Set(
    classifications
      .filter((c) => {
        if (c.category !== "review" && !c.needs_mid_frame) return false;
        if (job === "practice") {
          // Practice owns session-adjacent / mid-frame / climbing-video reviews.
          return true;
        }
        // Guide owns photo/meter-adjacent reviews only (not session videos).
        const item = items.find((i) => i.uuid === c.uuid);
        return item ? !/\.(mov|mp4|m4v)$/i.test(item.filename) : true;
      })
      .map((c) => c.uuid),
  );
  return buildReviewQueue(items, classifications).filter((r) =>
    relevant.has(r.uuid),
  );
}

/**
 * Practice job: indoor/outdoor session videos → clips → practice-import.
 * Sessions album ensure+add stays here. Own state / lock / plist.
 */
export async function runPracticePipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<PracticePipelineResult> {
  const cfg: PipelineConfig = { ...config, job: "practice" };
  const fetchBackend = overrides.fetch ?? new StubFetchBackend();
  const albumBackend =
    overrides.albums ??
    defaultAlbumBackend(Boolean(overrides.preferMemoryAlbums));

  const scan = prepareJobScan(metadataPath, cfg);
  let state = scan.state;
  const { classifications, filledNew, matches, place_fills, deduped } = scan;

  const fetchedPaths = new Map<string, string>();
  const downloads_planned: string[] = [];
  for (const c of classifications) {
    if (!needsPracticeFetch(c)) continue;
    downloads_planned.push(c.uuid);
    const purpose = c.needs_mid_frame ? "mid_frame" : "practice";
    const result = await fetchBackend.fetchOriginal({ uuid: c.uuid, purpose });
    if (result.path) fetchedPaths.set(c.uuid, result.path);
  }

  const sessions = groupSessions(filledNew, classifications, matches, {
    offPlaceWindowMin: cfg.session_window_min,
  });

  const agentic: AgenticWorkItem[] = [];
  for (const session of sessions) {
    if (isSessionCompleted(state, session.id)) continue;
    agentic.push({
      kind: "prose_notes",
      session_id: session.id,
      detail:
        "AGENTIC: write short prose note bullets for this session after Practice clipping",
    });
  }

  const review = filterReviewForJob(filledNew, classifications, "practice");
  for (const r of review) {
    agentic.push({
      kind: "review_ask",
      uuid: r.uuid,
      detail: `AGENTIC: ask the owner about review item one at a time — ${r.reason}`,
    });
  }
  writeReviewQueue(cfg.review_queue_path, review);

  const album_ensured = await albumBackend.ensureAlbum(cfg.sessions_album);
  const albumUuids = sessionsAlbumCandidates(classifications);
  const album_adds = await albumBackend.addToAlbum(
    cfg.sessions_album,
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
  const live = cfg.live_practice && !cfg.dry_run;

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
        for (const p of videoPaths) {
          await fetchBackend.deleteOriginal(p);
          for (const [u, path] of fetchedPaths) {
            if (path === p) fetchedPaths.delete(u);
          }
        }
      }
    }
  }

  if (!overrides.skipStateWrite && !cfg.dry_run) {
    if (sessions_completed.length) {
      state = markSessionsCompleted(state, sessions_completed);
    }
    // Mark everything practice finished with (including guide-destined photos —
    // Guide keeps its own state file). Session videos wait on exit 0.
    const toMark = uuidsToMarkProcessed({
      itemUuids: filledNew.map((i) => i.uuid),
      classifications,
      sessions,
      completedSessionIds: [...state.completed_session_ids],
    });
    state = markProcessed(state, toMark);
    state = markProcessed(state, deduped.dropped_uuids);
    saveState(cfg.state_path, state);
  }

  for (const [, path] of [...fetchedPaths]) {
    await fetchBackend.deleteOriginal(path);
  }

  return {
    job: "practice",
    scripted: {
      scanned: scan.allItemsRaw.length,
      new_items: filledNew.length,
      dedupe_dropped: deduped.dropped_uuids,
      place_fills,
      classifications,
      sessions,
      sessions_skipped,
      sessions_completed,
      review,
      album_ensured,
      album_adds,
      practice_results,
      downloads_planned,
    },
    agentic,
  };
}

/**
 * Guide job: boulder/guide photos + thermometer/conditions (timing + outdoor
 * place, OCR pre-filter) → Guide sink. Previews from PhotoKit `image --max`
 * only — never originals. Own state / lock / plist.
 */
export async function runGuidePipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<GuidePipelineResult> {
  const cfg: PipelineConfig = { ...config, job: "guide" };
  const fetchBackend = overrides.fetch ?? new StubFetchBackend();
  const guideSink =
    overrides.guideSink ??
    new ManifestGuideSink(
      cfg.guide_manifest_path ??
        join(dirname(cfg.state_path), "guide-manifest.jsonl"),
    );
  const meterReadings = overrides.meterReadings ?? new Map();

  const scan = prepareJobScan(metadataPath, cfg);
  let state = scan.state;
  const { classifications, filledNew, matches, place_fills, deduped } = scan;

  const fetchedPaths = new Map<string, string>();
  const downloads_planned: string[] = [];
  for (const c of classifications) {
    if (!needsGuideFetch(c)) continue;
    downloads_planned.push(c.uuid);
    // Always image --max for Guide; never originals / video720.
    const result = await fetchBackend.fetchOriginal({
      uuid: c.uuid,
      purpose: c.needs_meter_ocr || c.needs_meter_confirm ? "meter_read" : "downscale",
    });
    if (result.path) fetchedPaths.set(c.uuid, result.path);
  }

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
          "AGENTIC: OCR pre-filter passed — read meter digits (air_c, rh, dew_c, optional rock_c) with vision; then dew check for Guide",
      });
      continue;
    }
    const check = checkConditionsReading(reading, {
      toleranceC: cfg.dew_tolerance_c,
      rockMinC: cfg.rock_temp_min_c,
      rockMaxC: cfg.rock_temp_max_c,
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

  // CSV off by default — Coach reads conditions from Guide.
  if (
    cfg.write_conditions_csv &&
    cfg.conditions_csv_path &&
    conditions_rows.length
  ) {
    appendConditionsCsv(cfg.conditions_csv_path, conditions_rows);
  }

  const guide_entries: GuideManifestEntry[] = [];
  for (const c of classifications) {
    if (!c.destinations.includes("guide")) continue;
    if (c.category !== "guide_photo" && c.category !== "conditions_photo") {
      continue;
    }
    if (c.category === "conditions_photo" && !ocrPass.has(c.uuid)) continue;
    const preview = fetchedPaths.get(c.uuid);
    if (!preview) continue;
    const item = filledNew.find((i) => i.uuid === c.uuid)!;
    const match = matches.find((m) => m.uuid === c.uuid);
    guide_entries.push({
      uuid: c.uuid,
      kind: c.category,
      date: item.date,
      place_name:
        match?.cluster?.name ?? item.photos_place_name ?? "unknown",
      preview_path: preview,
    });
  }

  let guide_handoff = {
    ok: true,
    detail: "skipped",
    handed_off: [] as string[],
  };
  if (!overrides.skipGuideHandoff) {
    guide_handoff = await guideSink.handoff(guide_entries);
    if (guide_handoff.ok) {
      for (const uuid of guide_handoff.handed_off) {
        const p = fetchedPaths.get(uuid);
        if (p) {
          await fetchBackend.deleteOriginal(p);
          fetchedPaths.delete(uuid);
        }
      }
    }
  }

  const review = filterReviewForJob(filledNew, classifications, "guide");
  for (const r of review) {
    agentic.push({
      kind: "review_ask",
      uuid: r.uuid,
      detail: `AGENTIC: ask the owner about Guide review item one at a time — ${r.reason}`,
    });
  }
  writeReviewQueue(cfg.review_queue_path, review);

  if (!overrides.skipStateWrite && !cfg.dry_run) {
    const pendingMeter = new Set(
      classifications
        .filter((c) => c.needs_meter_confirm && ocrPass.has(c.uuid))
        .map((c) => c.uuid),
    );
    const handed = new Set(guide_handoff.handed_off);
    const toMark: string[] = [];
    for (const c of classifications) {
      if (c.category === "session_video") {
        // Leave for the Practice job's state.
        continue;
      }
      if (pendingMeter.has(c.uuid) && !meterReadings.has(c.uuid)) {
        // Keep for agentic meter read; still mark if already handed to Guide.
        if (!handed.has(c.uuid)) continue;
      }
      if (
        (c.category === "guide_photo" || c.category === "conditions_photo") &&
        c.destinations.includes("guide") &&
        !handed.has(c.uuid) &&
        !overrides.skipGuideHandoff
      ) {
        continue; // failed / missing preview — retry
      }
      toMark.push(c.uuid);
    }
    state = markProcessed(state, toMark);
    state = markProcessed(state, deduped.dropped_uuids);
    saveState(cfg.state_path, state);
  }

  // Leave pending agentic meter previews; delete the rest.
  for (const [uuid, path] of [...fetchedPaths]) {
    const c = classifications.find((x) => x.uuid === uuid);
    if (c?.needs_meter_confirm && ocrPass.has(uuid) && !meterReadings.has(uuid)) {
      continue;
    }
    await fetchBackend.deleteOriginal(path);
    fetchedPaths.delete(uuid);
  }

  return {
    job: "guide",
    scripted: {
      scanned: scan.allItemsRaw.length,
      new_items: filledNew.length,
      dedupe_dropped: deduped.dropped_uuids,
      place_fills,
      classifications,
      conditions_rows,
      guide_entries,
      guide_handoff,
      review,
      downloads_planned,
      meter_ocr,
    },
    agentic,
  };
}

/**
 * Backward-compatible entry: runs the Practice job.
 * Prefer runPracticePipeline / runGuidePipeline.
 */
export async function runPipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<PracticePipelineResult> {
  return runPracticePipeline(metadataPath, config, overrides);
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
