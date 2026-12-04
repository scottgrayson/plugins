/**
 * SCRIPTED: Idempotent state so overnight runs handle new items only and can
 * resume partial sessions without duplicating Practice handoffs.
 *
 * - processed_uuids: items whose scripted work is fully done
 * - completed_session_ids: sessions whose Practice handoff succeeded
 *
 * Session video UUIDs are marked processed only after their session completes
 * Practice (or dry-run skip). Other categories can be marked when queued/ignored.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ProcessedState {
  version: 2;
  processed_uuids: string[];
  /** Session ids that finished Practice handoff (or were intentionally skipped). */
  completed_session_ids: string[];
  updated_at: string;
}

/** Legacy v1 on disk. */
interface ProcessedStateV1 {
  version: 1;
  processed_uuids: string[];
  updated_at?: string;
}

export function emptyState(): ProcessedState {
  return {
    version: 2,
    processed_uuids: [],
    completed_session_ids: [],
    updated_at: new Date(0).toISOString(),
  };
}

export function loadState(path: string): ProcessedState {
  if (!existsSync(path)) return emptyState();
  const raw = JSON.parse(readFileSync(path, "utf8")) as
    | ProcessedState
    | ProcessedStateV1;
  if (!raw || !Array.isArray((raw as ProcessedState).processed_uuids)) {
    throw new Error(`invalid state file: ${path}`);
  }
  if (raw.version === 1) {
    return {
      version: 2,
      processed_uuids: [...new Set(raw.processed_uuids)],
      completed_session_ids: [],
      updated_at: raw.updated_at ?? new Date(0).toISOString(),
    };
  }
  if (raw.version !== 2) {
    throw new Error(`unsupported state version in ${path}`);
  }
  return {
    version: 2,
    processed_uuids: [...new Set(raw.processed_uuids)],
    completed_session_ids: [
      ...new Set(raw.completed_session_ids ?? []),
    ],
    updated_at: raw.updated_at ?? new Date(0).toISOString(),
  };
}

export function saveState(path: string, state: ProcessedState): void {
  mkdirSync(dirname(path), { recursive: true });
  const next: ProcessedState = {
    version: 2,
    processed_uuids: [...new Set(state.processed_uuids)].sort(),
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

export function markProcessed(
  state: ProcessedState,
  uuids: string[],
): ProcessedState {
  return {
    version: 2,
    processed_uuids: [...new Set([...state.processed_uuids, ...uuids])],
    completed_session_ids: [...state.completed_session_ids],
    updated_at: new Date().toISOString(),
  };
}

export function markSessionsCompleted(
  state: ProcessedState,
  sessionIds: string[],
): ProcessedState {
  return {
    version: 2,
    processed_uuids: [...state.processed_uuids],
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
