/**
 * SCRIPTED: Idempotent state so overnight runs handle new items only and can
 * resume partial sessions without duplicating Practice handoffs.
 *
 * - processed_uuids / processed_fingerprints: finished work
 * - completed_session_ids: sessions whose Practice handoff succeeded (exit 0)
 * - pending_album_uuids: Sessions album adds that failed (retry next run)
 * - practice_handoffs: practice-import JSON summaries (session ids, clip counts)
 * - retained_exports: 720p paths kept after a failed live attempt
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PracticeHandoffRecord {
  plugin_session_id: string;
  at: string;
  practice_session_ids: string[];
  clip_counts: number[];
  names: string[];
  ok: boolean;
  detail: string;
}

export interface RetainedExport {
  uuid: string;
  path: string;
  plugin_session_id: string;
  created_at: string;
}

export interface ProcessedState {
  version: 4;
  processed_uuids: string[];
  /** Fingerprints of finished items — skips later Photos copies with new UUIDs. */
  processed_fingerprints: string[];
  /** Session ids that finished Practice handoff (exit 0 only). */
  completed_session_ids: string[];
  /** Sessions album UUIDs that still need an add (Automation timeout, etc.). */
  pending_album_uuids: string[];
  /** Recent practice-import summaries for run log / resume inspection. */
  practice_handoffs: PracticeHandoffRecord[];
  /** 720p proxies retained after a failed live attempt until success or max age. */
  retained_exports: RetainedExport[];
  updated_at: string;
}

interface ProcessedStateV3 {
  version: 3;
  processed_uuids: string[];
  processed_fingerprints?: string[];
  completed_session_ids?: string[];
  updated_at?: string;
}

interface ProcessedStateV2 {
  version: 2;
  processed_uuids: string[];
  completed_session_ids?: string[];
  updated_at?: string;
}

interface ProcessedStateV1 {
  version: 1;
  processed_uuids: string[];
  updated_at?: string;
}

const MAX_HANDOFF_RECORDS = 50;

export function emptyState(): ProcessedState {
  return {
    version: 4,
    processed_uuids: [],
    processed_fingerprints: [],
    completed_session_ids: [],
    pending_album_uuids: [],
    practice_handoffs: [],
    retained_exports: [],
    updated_at: new Date(0).toISOString(),
  };
}

function normalizeV4(partial: {
  processed_uuids: string[];
  processed_fingerprints?: string[];
  completed_session_ids?: string[];
  pending_album_uuids?: string[];
  practice_handoffs?: PracticeHandoffRecord[];
  retained_exports?: RetainedExport[];
  updated_at?: string;
}): ProcessedState {
  return {
    version: 4,
    processed_uuids: [...new Set(partial.processed_uuids)],
    processed_fingerprints: [...new Set(partial.processed_fingerprints ?? [])],
    completed_session_ids: [...new Set(partial.completed_session_ids ?? [])],
    pending_album_uuids: [...new Set(partial.pending_album_uuids ?? [])],
    practice_handoffs: [...(partial.practice_handoffs ?? [])].slice(
      -MAX_HANDOFF_RECORDS,
    ),
    retained_exports: [...(partial.retained_exports ?? [])],
    updated_at: partial.updated_at ?? new Date(0).toISOString(),
  };
}

export function loadState(path: string): ProcessedState {
  if (!existsSync(path)) return emptyState();
  const raw = JSON.parse(readFileSync(path, "utf8")) as
    | ProcessedState
    | ProcessedStateV3
    | ProcessedStateV2
    | ProcessedStateV1;
  if (!raw || !Array.isArray((raw as ProcessedState).processed_uuids)) {
    throw new Error(`invalid state file: ${path}`);
  }
  if (raw.version === 1) {
    return normalizeV4({
      processed_uuids: raw.processed_uuids,
      updated_at: raw.updated_at,
    });
  }
  if (raw.version === 2) {
    return normalizeV4({
      processed_uuids: raw.processed_uuids,
      completed_session_ids: raw.completed_session_ids,
      updated_at: raw.updated_at,
    });
  }
  if (raw.version === 3) {
    return normalizeV4({
      processed_uuids: raw.processed_uuids,
      processed_fingerprints: raw.processed_fingerprints,
      completed_session_ids: raw.completed_session_ids,
      updated_at: raw.updated_at,
    });
  }
  if (raw.version !== 4) {
    throw new Error(`unsupported state version in ${path}`);
  }
  return normalizeV4(raw);
}

export function saveState(path: string, state: ProcessedState): void {
  mkdirSync(dirname(path), { recursive: true });
  const next = normalizeV4({
    ...state,
    updated_at: new Date().toISOString(),
  });
  // Sorted for stable diffs
  next.processed_uuids.sort();
  next.processed_fingerprints.sort();
  next.completed_session_ids.sort();
  next.pending_album_uuids.sort();
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
}

export function filterNewUuids(
  uuids: string[],
  state: ProcessedState,
): string[] {
  const seen = new Set(state.processed_uuids);
  return uuids.filter((u) => !seen.has(u));
}

/** Drop items whose uuid or fingerprint was already processed. */
export function filterNewItems<
  T extends { uuid: string; fingerprint?: string | null },
>(items: T[], state: ProcessedState): T[] {
  const seenU = new Set(state.processed_uuids);
  const seenF = new Set(state.processed_fingerprints);
  return items.filter((i) => {
    if (seenU.has(i.uuid)) return false;
    const fp = i.fingerprint?.trim();
    if (fp && seenF.has(fp)) return false;
    return true;
  });
}

export function markProcessed(
  state: ProcessedState,
  uuids: string[],
  fingerprints: string[] = [],
): ProcessedState {
  return normalizeV4({
    ...state,
    processed_uuids: [...state.processed_uuids, ...uuids],
    processed_fingerprints: [
      ...state.processed_fingerprints,
      ...fingerprints.map((f) => f.trim()).filter(Boolean),
    ],
    updated_at: new Date().toISOString(),
  });
}

export function markSessionsCompleted(
  state: ProcessedState,
  sessionIds: string[],
): ProcessedState {
  return normalizeV4({
    ...state,
    completed_session_ids: [...state.completed_session_ids, ...sessionIds],
    updated_at: new Date().toISOString(),
  });
}

export function isSessionCompleted(
  state: ProcessedState,
  sessionId: string,
): boolean {
  return state.completed_session_ids.includes(sessionId);
}

export function mergePendingAlbumUuids(
  state: ProcessedState,
  uuids: string[],
): ProcessedState {
  return normalizeV4({
    ...state,
    pending_album_uuids: [...state.pending_album_uuids, ...uuids],
    updated_at: new Date().toISOString(),
  });
}

export function clearPendingAlbumUuids(
  state: ProcessedState,
  uuids: string[],
): ProcessedState {
  const drop = new Set(uuids);
  return normalizeV4({
    ...state,
    pending_album_uuids: state.pending_album_uuids.filter((u) => !drop.has(u)),
    updated_at: new Date().toISOString(),
  });
}

export function recordPracticeHandoff(
  state: ProcessedState,
  record: PracticeHandoffRecord,
): ProcessedState {
  return normalizeV4({
    ...state,
    practice_handoffs: [...state.practice_handoffs, record],
    updated_at: new Date().toISOString(),
  });
}

export function upsertRetainedExports(
  state: ProcessedState,
  entries: RetainedExport[],
): ProcessedState {
  const byUuid = new Map(state.retained_exports.map((e) => [e.uuid, e]));
  for (const e of entries) byUuid.set(e.uuid, e);
  return normalizeV4({
    ...state,
    retained_exports: [...byUuid.values()],
    updated_at: new Date().toISOString(),
  });
}

export function clearRetainedExports(
  state: ProcessedState,
  uuids: string[],
): ProcessedState {
  const drop = new Set(uuids);
  return normalizeV4({
    ...state,
    retained_exports: state.retained_exports.filter((e) => !drop.has(e.uuid)),
    updated_at: new Date().toISOString(),
  });
}

/** Drop retained exports older than maxAgeDays (default 7). */
export function expireRetainedExports(
  state: ProcessedState,
  maxAgeDays: number,
  nowMs = Date.now(),
): { state: ProcessedState; expired: RetainedExport[] } {
  const cutoff = nowMs - maxAgeDays * 86_400_000;
  const keep: RetainedExport[] = [];
  const expired: RetainedExport[] = [];
  for (const e of state.retained_exports) {
    const t = Date.parse(e.created_at);
    if (!Number.isFinite(t) || t < cutoff) expired.push(e);
    else keep.push(e);
  }
  return {
    state: normalizeV4({
      ...state,
      retained_exports: keep,
      updated_at: new Date().toISOString(),
    }),
    expired,
  };
}

/**
 * UUIDs that are safe to mark processed after a run:
 * - all non-session_video items from this batch
 * - session_video items only when their session is in completedSessionIds
 */
export function uuidsToMarkProcessed(input: {
  itemUuids: string[];
  classifications: { uuid: string; category: string }[];
  sessions: { id: string; item_uuids: string[] }[];
  completedSessionIds: string[];
}): string[] {
  const classByUuid = new Map(
    input.classifications.map((c) => [c.uuid, c.category]),
  );
  const sessionByItem = new Map<string, string>();
  for (const s of input.sessions) {
    for (const u of s.item_uuids) sessionByItem.set(u, s.id);
  }
  const doneSessions = new Set(input.completedSessionIds);
  const out: string[] = [];
  for (const uuid of input.itemUuids) {
    const cat = classByUuid.get(uuid);
    if (cat === "session_video") {
      const sid = sessionByItem.get(uuid);
      if (sid && doneSessions.has(sid)) out.push(uuid);
      continue;
    }
    out.push(uuid);
  }
  return out;
}

/** Fingerprints for a set of uuids (from items). */
export function fingerprintsForUuids(
  uuids: string[],
  items: { uuid: string; fingerprint?: string | null }[],
): string[] {
  const byUuid = new Map(items.map((i) => [i.uuid, i.fingerprint]));
  const out: string[] = [];
  for (const u of uuids) {
    const fp = byUuid.get(u)?.trim();
    if (fp) out.push(fp);
  }
  return out;
}

/**
 * Query cursor for --added-after: only advance on live runs.
 * If work remains (failed sessions / pending meters), use the oldest pending
 * item date so those items are queried again.
 */
export function computeQueryCursor(input: {
  dryRun: boolean;
  live: boolean;
  pendingItemDates: string[];
  nowIso?: string;
}): { advance: boolean; iso: string | null; reason: string } {
  if (input.dryRun || !input.live) {
    return {
      advance: false,
      iso: null,
      reason: "dry-run / not live — do not advance last-success",
    };
  }
  if (input.pendingItemDates.length) {
    const sorted = [...input.pendingItemDates].sort();
    return {
      advance: true,
      iso: sorted[0]!,
      reason: "live with pending work — cursor at oldest pending item",
    };
  }
  return {
    advance: true,
    iso: input.nowIso ?? new Date().toISOString(),
    reason: "live run fully completed",
  };
}
