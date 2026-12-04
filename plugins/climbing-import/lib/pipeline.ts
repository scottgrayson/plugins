/**
 * SCRIPTED overnight pipelines.
 *
 * Shared: metadata scan, dedupe, place-fill, cluster match (see scan.ts).
 * Practice job: session videos → video720 → practice-import + Sessions album.
 * Guide job: guide_photo + conditions meters → image --max → Guide sink.
 *
 * Dry-run: no album writes, no Guide manifest, no last-success advance, no state
 * write. Practice still plans video paths for handoff inspection.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyItems,
  isVideo,
  needsGuideFetch,
  needsPracticeFetch,
} from "./classify.js";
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
  type PracticeImportSummary,
} from "./practice.js";
import { buildReviewQueue, writeReviewQueue } from "./review.js";
import { prepareJobScan } from "./scan.js";
import { groupSessions } from "./sessions.js";
import {
  clearPendingAlbumUuids,
  clearRetainedExports,
  computeQueryCursor,
  expireRetainedExports,
  fingerprintsForUuids,
  isSessionCompleted,
  markProcessed,
  markSessionsCompleted,
  mergePendingAlbumUuids,
  recordPracticeHandoff,
  saveState,
  upsertRetainedExports,
  uuidsToMarkProcessed,
  type PracticeHandoffRecord,
  type RetainedExport,
} from "./state.js";
import {
  DryRunAlbumBackend,
  MemoryAlbumBackend,
  OsascriptAlbumBackend,
  sessionsAlbumCandidates,
  type AlbumAddResult,
  type AlbumBackend,
  type EnsureAlbumResult,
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

export interface QueryCursorResult {
  advance: boolean;
  iso: string | null;
  reason: string;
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
    album_ensured: EnsureAlbumResult;
    album_adds: AlbumAddResult[];
    practice_results: {
      session_id: string;
      ok: boolean;
      detail: string;
      video_paths: string[];
      planned: boolean;
      practice_session_ids?: string[];
      clip_counts?: number[];
      summary?: PracticeImportSummary | null;
    }[];
    downloads_planned: string[];
    query_cursor: QueryCursorResult;
    /** Where the review queue was written (null if skipped). */
    review_path: string | null;
    pending_album_uuids: string[];
    album_errors: string[];
    retained_exports: RetainedExport[];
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
    guide_handoff: {
      ok: boolean;
      detail: string;
      handed_off: string[];
      dry_run: boolean;
      pending_ocr: string[];
      would_send: string[];
    };
    review: ReviewItem[];
    album_ensured: EnsureAlbumResult;
    album_adds: AlbumAddResult[];
    downloads_planned: string[];
    meter_ocr: {
      uuid: string;
      pass: boolean;
      available: boolean;
      pending: boolean;
      detail: string;
    }[];
    query_cursor: QueryCursorResult;
    /** Where the review queue was written (null if skipped). */
    review_path: string | null;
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
  /** Write query cursor for overnight --added-after (live runs only). */
  queryCursorPath?: string;
  downloadDir?: string;
  /** Dry-run review queue / inspection output directory (--out). */
  outDir?: string;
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

export function defaultAlbumBackend(
  preferMemory = false,
  dryPlan = false,
): AlbumBackend {
  if (preferMemory || process.env.CLIMBING_IMPORT_ALBUM_BACKEND === "memory") {
    return new MemoryAlbumBackend();
  }
  if (process.platform === "darwin") {
    const here = dirname(fileURLToPath(import.meta.url));
    const root = here.endsWith("lib") ? join(here, "..") : join(here, "..", "..");
    const helper = join(root, "helpers", "add-to-album.applescript");
    return new OsascriptAlbumBackend(helper, dryPlan);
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
        if (job === "practice") return true;
        const item = items.find((i) => i.uuid === c.uuid);
        return item ? !/\.(mov|mp4|m4v)$/i.test(item.filename) : true;
      })
      .map((c) => c.uuid),
  );
  return buildReviewQueue(items, classifications).filter((r) =>
    relevant.has(r.uuid),
  );
}

function plannedVideoPath(uuid: string, downloadDir: string): string {
  return join(downloadDir, `${uuid}.720.mp4`);
}

function writeQueryCursor(
  path: string | undefined,
  cursor: QueryCursorResult,
): void {
  if (!path || !cursor.advance || !cursor.iso) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${cursor.iso}\n`);
}

/** Dry-run must not write review queues under ~/.config — /tmp or --out only. */
export function resolveReviewWritePath(
  configured: string,
  dry: boolean,
  job: ImportJob,
  outDir?: string,
): string | null {
  if (!dry) return configured;
  if (outDir) return join(outDir, `review-${job}.json`);
  // Explicit /tmp paths (or TMPDIR) are allowed for dry-run inspection.
  const tmp = process.env.TMPDIR || "/tmp";
  if (
    configured.startsWith("/tmp/") ||
    configured.startsWith(`${tmp.replace(/\/$/, "")}/`)
  ) {
    return configured;
  }
  return join("/tmp", `climbing-import-review-${job}.json`);
}

export function maybeWriteReviewQueue(
  path: string | null,
  items: ReviewItem[],
): string | null {
  if (!path) return null;
  writeReviewQueue(path, items);
  return path;
}

/** Remove the download dir when empty (no leftover planned-path shells). */
export function cleanupEmptyDownloadDir(downloadDir: string): void {
  try {
    const left = readdirSync(downloadDir);
    if (left.length === 0) rmdirSync(downloadDir);
  } catch {
    // missing or not empty
  }
}

/** Practice reports videos only — drop guide/meter still classifications. */
export function filterPracticeClassifications(
  items: PhotoItem[],
  classifications: Classification[],
): Classification[] {
  const byUuid = new Map(items.map((i) => [i.uuid, i]));
  return classifications.filter((c) => {
    const item = byUuid.get(c.uuid);
    if (!item) return false;
    if (c.needs_mid_frame) return true;
    return isVideo(item);
  });
}

/**
 * Practice job: indoor/outdoor session videos → clips → practice-import.
 * Sessions album ensure+add stays here (session videos only). Own state/lock.
 */
export async function runPracticePipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<PracticePipelineResult> {
  const cfg: PipelineConfig = { ...config, job: "practice" };
  const fetchBackend = overrides.fetch ?? new StubFetchBackend();
  const dry = Boolean(cfg.dry_run);
  const albumBackend = dry
    ? new DryRunAlbumBackend()
    : (overrides.albums ??
      defaultAlbumBackend(Boolean(overrides.preferMemoryAlbums), false));

  const scan = prepareJobScan(metadataPath, cfg);
  let state = scan.state;
  const { filledNew, matches, place_fills, deduped } = scan;
  // Practice output is videos only — no guide/meter stills in classify report.
  const classifications = filterPracticeClassifications(
    filledNew,
    scan.classifications,
  );
  const videoItems = filledNew.filter((i) =>
    classifications.some((c) => c.uuid === i.uuid),
  );

  const downloadDir =
    overrides.downloadDir ??
    process.env.CLIMBING_IMPORT_DOWNLOAD_DIR ??
    join("/tmp", "climbing-import-downloads");

  // Expire stale retained 720p copies first (failed prior runs).
  if (!dry) {
    const expired = expireRetainedExports(
      state,
      cfg.retained_export_max_age_days,
    );
    state = expired.state;
    for (const e of expired.expired) {
      await fetchBackend.deleteOriginal(e.path);
    }
  }

  const retainedByUuid = new Map(
    state.retained_exports.map((e) => [e.uuid, e]),
  );
  const fetchedPaths = new Map<string, string>();
  const downloads_planned: string[] = [];
  for (const c of classifications) {
    if (!needsPracticeFetch(c)) continue;
    downloads_planned.push(c.uuid);
    const retained = retainedByUuid.get(c.uuid);
    if (retained && existsSync(retained.path)) {
      fetchedPaths.set(c.uuid, retained.path);
      continue;
    }
    const purpose = c.needs_mid_frame ? "mid_frame" : "practice";
    const result = await fetchBackend.fetchOriginal({ uuid: c.uuid, purpose });
    if (result.path) {
      fetchedPaths.set(c.uuid, result.path);
    } else if (dry && !c.needs_mid_frame) {
      // Dry-run plan path so handoff argv is inspectable without uploading.
      fetchedPaths.set(c.uuid, plannedVideoPath(c.uuid, downloadDir));
    }
  }

  const sessions = groupSessions(videoItems, classifications, matches, {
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

  const review = filterReviewForJob(videoItems, classifications, "practice");
  for (const r of review) {
    agentic.push({
      kind: "review_ask",
      uuid: r.uuid,
      detail: `AGENTIC: ask the owner about review item one at a time — ${r.reason}`,
    });
  }
  const reviewPath = resolveReviewWritePath(
    cfg.review_queue_path,
    dry,
    "practice",
    overrides.outDir,
  );
  maybeWriteReviewQueue(reviewPath, review);

  // Albums: never abort the run on Automation timeout / busy Photos.
  // Retry pending adds from prior runs, then this batch.
  const album_errors: string[] = [];
  const albumCandidateUuids = [
    ...new Set([
      ...state.pending_album_uuids,
      ...sessionsAlbumCandidates(classifications, []),
    ]),
  ];
  let album_ensured: EnsureAlbumResult = {
    name: cfg.sessions_album,
    created: false,
    existed: false,
    ok: true,
  };
  let album_adds: AlbumAddResult[] = [];
  try {
    album_ensured = await albumBackend.ensureAlbum(cfg.sessions_album);
    if (album_ensured.ok === false) {
      album_errors.push(
        `ensureAlbum: ${album_ensured.detail ?? "failed"}`,
      );
      album_adds = albumCandidateUuids.map((uuid) => ({
        uuid,
        added: false,
        skipped: false,
        detail: album_ensured.detail ?? "ensure failed",
      }));
    } else {
      album_adds = await albumBackend.addToAlbum(
        cfg.sessions_album,
        albumCandidateUuids,
      );
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    album_errors.push(`album: ${detail}`);
    album_ensured = {
      name: cfg.sessions_album,
      created: false,
      existed: false,
      ok: false,
      detail,
    };
    album_adds = albumCandidateUuids.map((uuid) => ({
      uuid,
      added: false,
      skipped: false,
      detail,
    }));
  }

  const albumOkUuids = album_adds
    .filter((a) => a.added || a.skipped)
    .map((a) => a.uuid);
  const albumFailUuids = album_adds
    .filter((a) => !a.added && !a.skipped)
    .map((a) => a.uuid);
  for (const a of album_adds) {
    if (!a.added && !a.skipped) {
      album_errors.push(`${a.uuid}: ${a.detail}`);
    }
  }
  if (!dry) {
    state = clearPendingAlbumUuids(state, albumOkUuids);
    if (albumFailUuids.length) {
      state = mergePendingAlbumUuids(state, albumFailUuids);
    }
  }

  const practice_results: PracticePipelineResult["scripted"]["practice_results"] =
    [];
  const sessions_skipped: string[] = [];
  const sessions_completed: string[] = [];
  const practiceBin = resolvePracticeBin(
    process.env.CLIMBING_IMPORT_PRACTICE_BIN,
  );
  const live = cfg.live_practice && !dry;
  const retainNow = new Date().toISOString();

  if (!overrides.skipPractice) {
    for (const session of sessions) {
      if (isSessionCompleted(state, session.id)) {
        sessions_skipped.push(session.id);
        continue;
      }
      const videoUuids = session.item_uuids.filter(
        (u) =>
          classifications.find((c) => c.uuid === u)?.category ===
          "session_video",
      );
      const videoPaths = videoUuids
        .map((u) => fetchedPaths.get(u))
        .filter((p): p is string => Boolean(p));

      // Never call practice-import with zero videos — report plan instead.
      if (!videoPaths.length) {
        practice_results.push({
          session_id: session.id,
          ok: false,
          detail: "no video paths planned — skipped practice-import",
          video_paths: [],
          planned: true,
        });
        continue;
      }

      // One CLI call with all videos → practice-import names them "Place date (i/n)".
      // practice-import cannot put several videos in one Practice session (app change).
      const args = sessionToPracticeArgs(
        session,
        videoPaths,
        !live,
        cfg.practice_activity,
      );
      const result = await runPracticeImport({
        ...args,
        dryRun: !live,
        bin: practiceBin,
      });

      const summary = result.summary;
      const practice_session_ids =
        summary?.sessions.map((s) => s.session_id).filter((id): id is string => Boolean(id)) ??
        [];
      const clip_counts = summary?.sessions.map((s) => s.clip_count) ?? [];
      const names = summary?.sessions.map((s) => s.name) ?? [];

      // Live: only exit 0 completes. Dry-run: never complete (retry on live).
      const treatComplete = live && result.exitCode === 0;
      const detail = treatComplete
        ? `practice-import ok sessions=${practice_session_ids.length || videoPaths.length} clips=${clip_counts.reduce((a, b) => a + b, 0)}`
        : dry
          ? `dry-run plan paths=${videoPaths.length} name=${args.name} activity=${args.activity} tags=${args.tags.join(",")}`
          : redactLen(
              result.stderr ||
                `practice-import failed (exit ${String(result.exitCode)})`,
            );

      practice_results.push({
        session_id: session.id,
        ok: result.exitCode === 0,
        detail,
        video_paths: videoPaths,
        planned: dry,
        practice_session_ids,
        clip_counts,
        summary,
      });

      if (!dry) {
        const handoff: PracticeHandoffRecord = {
          plugin_session_id: session.id,
          at: retainNow,
          practice_session_ids,
          clip_counts,
          names,
          ok: Boolean(treatComplete),
          detail,
        };
        state = recordPracticeHandoff(state, handoff);
        // Always echo a compact line into the run log (stdout JSON includes this too).
        console.error(
          JSON.stringify({
            practice_handoff: handoff,
          }),
        );
      }

      if (treatComplete) {
        sessions_completed.push(session.id);
        state = clearRetainedExports(state, videoUuids);
        for (const p of videoPaths) {
          await fetchBackend.deleteOriginal(p);
          for (const [u, path] of fetchedPaths) {
            if (path === p) fetchedPaths.delete(u);
          }
        }
      } else if (live) {
        // Keep 720p copies for retry — do not re-export next run.
        const keep: RetainedExport[] = [];
        for (const u of videoUuids) {
          const path = fetchedPaths.get(u);
          if (!path) continue;
          keep.push({
            uuid: u,
            path,
            plugin_session_id: session.id,
            created_at: retainNow,
          });
        }
        if (keep.length) state = upsertRetainedExports(state, keep);
      }
    }
  }

  const pendingDates: string[] = [];
  for (const session of sessions) {
    if (isSessionCompleted(state, session.id)) continue;
    if (sessions_completed.includes(session.id)) continue;
    for (const u of session.item_uuids) {
      const item = filledNew.find((i) => i.uuid === u);
      if (item) pendingDates.push(item.date);
    }
  }
  // Pending album work should also keep the query cursor from jumping past items.
  if (state.pending_album_uuids.length && !dry) {
    for (const u of state.pending_album_uuids) {
      const item =
        filledNew.find((i) => i.uuid === u) ??
        scan.allItemsRaw.find((i) => i.uuid === u);
      if (item) pendingDates.push(item.date);
    }
  }

  const query_cursor = computeQueryCursor({
    dryRun: dry,
    live,
    pendingItemDates: pendingDates,
  });

  // State may update when not --dry-run, but sessions only complete on live
  // exit 0. last-success (query cursor) advances only when live.
  if (!overrides.skipStateWrite && !dry) {
    if (sessions_completed.length) {
      state = markSessionsCompleted(state, sessions_completed);
    }
    const toMark = uuidsToMarkProcessed({
      itemUuids: filledNew.map((i) => i.uuid),
      classifications,
      sessions,
      completedSessionIds: [...state.completed_session_ids],
    });
    state = markProcessed(
      state,
      toMark,
      fingerprintsForUuids(toMark, filledNew),
    );
    state = markProcessed(
      state,
      deduped.dropped_uuids,
      fingerprintsForUuids(deduped.dropped_uuids, scan.deduped.items),
    );
    saveState(cfg.state_path, state);
  }

  writeQueryCursor(overrides.queryCursorPath, query_cursor);

  // Delete only mid-frame / non-retained leftovers. Failed live sessions keep 720p.
  const retainedPaths = new Set(state.retained_exports.map((e) => e.path));
  for (const [, path] of [...fetchedPaths]) {
    if (dry) continue;
    if (retainedPaths.has(path)) continue;
    await fetchBackend.deleteOriginal(path);
  }

  cleanupEmptyDownloadDir(downloadDir);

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
      query_cursor,
      review_path: reviewPath,
      pending_album_uuids: dry ? [] : [...state.pending_album_uuids],
      album_errors,
      retained_exports: dry ? [] : [...state.retained_exports],
    },
    agentic,
  };
}

/**
 * Guide job: boulder/guide photos + thermometer/conditions → Guide sink.
 * Dry-run: no manifest write; report pending OCR / would-send.
 */
export async function runGuidePipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<GuidePipelineResult> {
  const cfg: PipelineConfig = { ...config, job: "guide" };
  const fetchBackend = overrides.fetch ?? new StubFetchBackend();
  const dry = Boolean(cfg.dry_run);
  const guideSink =
    overrides.guideSink ??
    new ManifestGuideSink(
      cfg.guide_manifest_path ??
        join(dirname(cfg.state_path), "guide-manifest.jsonl"),
    );
  const meterReadings = overrides.meterReadings ?? new Map();
  const albumBackend = dry
    ? new DryRunAlbumBackend()
    : (overrides.albums ??
      defaultAlbumBackend(Boolean(overrides.preferMemoryAlbums), false));

  const scan = prepareJobScan(metadataPath, cfg);
  let state = scan.state;
  const { classifications, filledNew, matches, place_fills, deduped } = scan;

  const fetchedPaths = new Map<string, string>();
  const downloads_planned: string[] = [];
  for (const c of classifications) {
    if (!needsGuideFetch(c)) continue;
    downloads_planned.push(c.uuid);
    const result = await fetchBackend.fetchOriginal({
      uuid: c.uuid,
      purpose:
        c.needs_meter_ocr || c.needs_meter_confirm ? "meter_read" : "downscale",
    });
    if (result.path) fetchedPaths.set(c.uuid, result.path);
  }

  const meter_ocr: GuidePipelineResult["scripted"]["meter_ocr"] = [];
  const ocrPass = new Set<string>();
  const pendingOcr: string[] = [];

  for (const c of classifications) {
    if (!c.needs_meter_ocr && !c.needs_meter_confirm) continue;
    const path = fetchedPaths.get(c.uuid) ?? null;
    const ocr = await prefilterMeterCandidate(
      c.uuid,
      path,
      overrides.ocrExtract,
    );
    meter_ocr.push({
      uuid: ocr.uuid,
      pass: ocr.pass,
      available: ocr.available,
      pending: ocr.pending,
      detail: ocr.detail,
    });
    if (ocr.pass) {
      ocrPass.add(c.uuid);
      continue;
    }
    // OCR failure / missing image / no tool → pending OCR (would-check).
    // Keep conditions_photo; do NOT demote to guide_photo or "not a meter".
    if (ocr.pending) {
      c.needs_meter_ocr = true;
      c.needs_meter_confirm = false;
      c.reasons.push(ocr.detail);
      pendingOcr.push(c.uuid);
      continue;
    }
    c.needs_meter_confirm = false;
    c.needs_meter_ocr = false;
    // OCR ran but no %/degree → outdoor still becomes boulder/guide candidate.
    const item = filledNew.find((i) => i.uuid === c.uuid);
    const match = matches.find((m) => m.uuid === c.uuid);
    if (item && match?.cluster?.kind === "outdoor") {
      c.category = "guide_photo";
      c.destinations = ["guide"];
      c.reasons.push(
        "OCR lacks meter marks — outdoor still → boulder/guide",
      );
    } else {
      c.category = "review";
      c.destinations = [];
      c.reasons.push("OCR lacks meter marks — not a meter");
    }
    const p = fetchedPaths.get(c.uuid);
    if (p && c.category !== "guide_photo") {
      await fetchBackend.deleteOriginal(p);
      fetchedPaths.delete(c.uuid);
    }
  }

  const conditions_rows: ConditionsRow[] = [];
  const agentic: AgenticWorkItem[] = [];

  for (const c of classifications) {
    if (!ocrPass.has(c.uuid) || c.category !== "conditions_photo") continue;
    c.needs_meter_confirm = true;
    const reading = meterReadings.get(c.uuid);
    if (!reading) {
      agentic.push({
        kind: "meter_read",
        uuid: c.uuid,
        detail:
          "AGENTIC: OCR pre-filter passed — read meter digits with vision; then dew check for Guide",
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

  if (
    !dry &&
    cfg.write_conditions_csv &&
    cfg.conditions_csv_path &&
    conditions_rows.length
  ) {
    appendConditionsCsv(cfg.conditions_csv_path, conditions_rows);
  }

  const guide_entries: GuideManifestEntry[] = [];
  const would_send: string[] = [];
  for (const c of classifications) {
    if (!c.destinations.includes("guide")) continue;
    if (c.category !== "guide_photo" && c.category !== "conditions_photo") {
      continue;
    }
    if (c.category === "conditions_photo" && !ocrPass.has(c.uuid)) continue;
    const item = filledNew.find((i) => i.uuid === c.uuid)!;
    const match = matches.find((m) => m.uuid === c.uuid);
    const preview =
      fetchedPaths.get(c.uuid) ??
      (dry ? join("/tmp", "climbing-import-downloads", `${c.uuid}.jpg`) : null);
    if (!preview && !dry) continue;
    would_send.push(c.uuid);
    if (dry) continue; // no manifest entries written on dry-run
    guide_entries.push({
      uuid: c.uuid,
      kind: c.category as "guide_photo" | "conditions_photo",
      date: item.date,
      place_name:
        match?.cluster?.name ?? item.photos_place_name ?? "unknown",
      preview_path: preview!,
    });
  }

  let guide_handoff: GuidePipelineResult["scripted"]["guide_handoff"] = {
    ok: true,
    detail: dry ? "dry-run: no manifest write" : "skipped",
    handed_off: [],
    dry_run: dry,
    pending_ocr: pendingOcr,
    would_send,
  };

  if (!dry && !overrides.skipGuideHandoff) {
    const result = await guideSink.handoff(guide_entries);
    guide_handoff = {
      ...result,
      dry_run: false,
      pending_ocr: pendingOcr,
      would_send,
    };
    if (result.ok) {
      for (const uuid of result.handed_off) {
        const p = fetchedPaths.get(uuid);
        if (p) {
          await fetchBackend.deleteOriginal(p);
          fetchedPaths.delete(uuid);
        }
      }
    }
  } else if (dry) {
    guide_handoff.detail = pendingOcr.length
      ? `dry-run: ${would_send.length} would-send, ${pendingOcr.length} pending OCR`
      : `dry-run: ${would_send.length} would-send (no manifest write)`;
  }

  // Confirmed meters → Sessions album (session videos added by Practice job).
  const albumUuids = sessionsAlbumCandidates(classifications, ocrPass);
  const album_ensured = await albumBackend.ensureAlbum(cfg.sessions_album);
  const album_adds = await albumBackend.addToAlbum(
    cfg.sessions_album,
    albumUuids,
  );

  const review = filterReviewForJob(filledNew, classifications, "guide");
  for (const r of review) {
    agentic.push({
      kind: "review_ask",
      uuid: r.uuid,
      detail: `AGENTIC: ask the owner about Guide review item one at a time — ${r.reason}`,
    });
  }
  const reviewPath = resolveReviewWritePath(
    cfg.review_queue_path,
    dry,
    "guide",
    overrides.outDir,
  );
  maybeWriteReviewQueue(reviewPath, review);

  const pendingDates: string[] = [];
  for (const c of classifications) {
    if (pendingOcr.includes(c.uuid)) {
      const item = filledNew.find((i) => i.uuid === c.uuid);
      if (item) pendingDates.push(item.date);
    }
    if (
      c.category === "conditions_photo" &&
      ocrPass.has(c.uuid) &&
      !meterReadings.has(c.uuid) &&
      !guide_handoff.handed_off.includes(c.uuid)
    ) {
      const item = filledNew.find((i) => i.uuid === c.uuid);
      if (item) pendingDates.push(item.date);
    }
  }

  const live = !dry;
  const query_cursor = computeQueryCursor({
    dryRun: dry,
    live,
    pendingItemDates: pendingDates,
  });

  if (!overrides.skipStateWrite && !dry) {
    const pendingMeter = new Set(
      classifications
        .filter(
          (c) =>
            c.category === "conditions_photo" &&
            ocrPass.has(c.uuid) &&
            !meterReadings.has(c.uuid),
        )
        .map((c) => c.uuid),
    );
    const handed = new Set(guide_handoff.handed_off);
    const toMark: string[] = [];
    for (const c of classifications) {
      if (c.category === "session_video") continue;
      if (pendingOcr.includes(c.uuid)) continue;
      if (pendingMeter.has(c.uuid) && !handed.has(c.uuid)) continue;
      if (
        (c.category === "guide_photo" || c.category === "conditions_photo") &&
        c.destinations.includes("guide") &&
        !handed.has(c.uuid) &&
        !overrides.skipGuideHandoff
      ) {
        continue;
      }
      toMark.push(c.uuid);
    }
    state = markProcessed(
      state,
      toMark,
      fingerprintsForUuids(toMark, filledNew),
    );
    state = markProcessed(
      state,
      deduped.dropped_uuids,
      fingerprintsForUuids(deduped.dropped_uuids, scan.deduped.items),
    );
    saveState(cfg.state_path, state);
  }

  writeQueryCursor(overrides.queryCursorPath, query_cursor);

  const downloadDir =
    overrides.downloadDir ??
    process.env.CLIMBING_IMPORT_DOWNLOAD_DIR ??
    join("/tmp", "climbing-import-downloads");

  for (const [uuid, path] of [...fetchedPaths]) {
    const c = classifications.find((x) => x.uuid === uuid);
    if (
      c?.category === "conditions_photo" &&
      ocrPass.has(uuid) &&
      !meterReadings.has(uuid)
    ) {
      continue;
    }
    if (!dry) await fetchBackend.deleteOriginal(path);
    fetchedPaths.delete(uuid);
  }

  cleanupEmptyDownloadDir(downloadDir);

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
      album_ensured,
      album_adds,
      downloads_planned,
      meter_ocr,
      query_cursor,
      review_path: reviewPath,
    },
    agentic,
  };
}

export async function runPipeline(
  metadataPath: string,
  config: PipelineConfig,
  overrides: PipelineOverrides = {},
): Promise<PracticePipelineResult> {
  return runPracticePipeline(metadataPath, config, overrides);
}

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
