/**
 * SCRIPTED: Idempotent state so overnight runs handle new items only and can
 * resume partial sessions without duplicating Practice handoffs.
 *
 * - processed_uuids / processed_fingerprints: finished work
 * - completed_session_ids: sessions whose Practice handoff succeeded (exit 0)
 *
 * Session video UUIDs are marked processed only after their session completes.
 * Fingerprints skip later album copies with new UUIDs.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ProcessedState {
  version: 3;
  processed_uuids: string[];
  /** Fingerprints of finished items — skips later Photos copies with new UUIDs. */
  processed_fingerprints: string[];
  /** Session ids that finished Practice handoff (exit 0 only). */
  completed_session_ids: string[];
  updated_at: string;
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

export function emptyState(): ProcessedState {
  return {
    version: 3,
    processed_uuids: [],
    processed_fingerprints: [],
    completed_session_ids: [],
    updated_at: new Date(0).toISOString(),
  };
}

export function loadState(path: string): ProcessedState {
  if (!existsSync(path)) return emptyState();
  const raw = JSON.parse(readFileSync(path, "utf8")) as
    | ProcessedState
    | ProcessedStateV2
    | ProcessedStateV1;
  if (!raw || !Array.isArray((raw as ProcessedState).processed_uuids)) {
    throw new Error(`invalid state file: ${path}`);
  }
  if (raw.version === 1) {
    return {
      version: 3,
      processed_uuids: [...new Set(raw.processed_uuids)],
      processed_fingerprints: [],
      completed_session_ids: [],
      updated_at: raw.updated_at ?? new Date(0).toISOString(),
    };
  }
  if (raw.version === 2) {
    return {
      version: 3,
      processed_uuids: [...new Set(raw.processed_uuids)],
      processed_fingerprints: [],
      completed_session_ids: [
        ...new Set(raw.completed_session_ids ?? []),
      ],
      updated_at: raw.updated_at ?? new Date(0).toISOString(),
    };
  }
  if (raw.version !== 3) {
    throw new Error(`unsupported state version in ${path}`);
  }
  return {
    version: 3,
    processed_uuids: [...new Set(raw.processed_uuids)],
    processed_fingerprints: [
      ...new Set(raw.processed_fingerprints ?? []),
    ],
    completed_session_ids: [
      ...new Set(raw.completed_session_ids ?? []),
    ],
    updated_at: raw.updated_at ?? new Date(0).toISOString(),
  };
}

export function saveState(path: string, state: ProcessedState): void {
  mkdirSync(dirname(path), { recursive: true });
  const next: ProcessedState = {
    version: 3,
    processed_uuids: [...new Set(state.processed_uuids)].sort(),
    processed_fingerprints: [...new Set(state.processed_fingerprints)].sort(),
    completed_session_ids: [...new Set(state.completed_session_ids)].sort(),
    updated_at: new Date().toISOString(),
  };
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
export function filterNewItems<T extends { uuid: string; fingerprint?: string | null }>(
  items: T[],
  state: ProcessedState,
): T[] {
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
  return {
    version: 3,
    processed_uuids: [...new Set([...state.processed_uuids, ...uuids])],
    processed_fingerprints: [
      ...new Set([
        ...state.processed_fingerprints,
        ...fingerprints.map((f) => f.trim()).filter(Boolean),
      ]),
    ],
    completed_session_ids: [...state.completed_session_ids],
    updated_at: new Date().toISOString(),
  };
}

export function markSessionsCompleted(
  state: ProcessedState,
  sessionIds: string[],
): ProcessedState {
  return {
    version: 3,
    processed_uuids: [...state.processed_uuids],
    processed_fingerprints: [...state.processed_fingerprints],
    completed_session_ids: [
      ...new Set([...state.completed_session_ids, ...sessionIds]),
    ],
    updated_at: new Date().toISOString(),
  };
}

export function isSessionCompleted(
  state: ProcessedState,
  sessionId: string,
): boolean {
  return state.completed_session_ids.includes(sessionId);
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
