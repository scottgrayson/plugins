/**
 * SCRIPTED: Idempotent state of processed Photo UUIDs so overnight runs handle new items only.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ProcessedState {
  version: 1;
  processed_uuids: string[];
  updated_at: string;
}

export function emptyState(): ProcessedState {
  return { version: 1, processed_uuids: [], updated_at: new Date(0).toISOString() };
}

export function loadState(path: string): ProcessedState {
  if (!existsSync(path)) return emptyState();
  const raw = JSON.parse(readFileSync(path, "utf8")) as ProcessedState;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.processed_uuids)) {
    throw new Error(`invalid state file: ${path}`);
  }
  return {
    version: 1,
    processed_uuids: [...new Set(raw.processed_uuids)],
    updated_at: raw.updated_at ?? new Date(0).toISOString(),
  };
}

export function saveState(path: string, state: ProcessedState): void {
  mkdirSync(dirname(path), { recursive: true });
  const next: ProcessedState = {
    version: 1,
    processed_uuids: [...new Set(state.processed_uuids)].sort(),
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

export function markProcessed(state: ProcessedState, uuids: string[]): ProcessedState {
  return {
    version: 1,
    processed_uuids: [...new Set([...state.processed_uuids, ...uuids])],
    updated_at: new Date().toISOString(),
  };
}
