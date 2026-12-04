/**
 * SCRIPTED: Conditions CSV writer.
 * Output path is configurable (typically a private notes repo, not this one).
 */

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import type { ConditionsRow, DewCheckResult } from "./types.js";

export const CONDITIONS_HEADER =
  "date,time_et,place,air_c,rh,dew_c,rock_c,source_uuid,check";

/** Format a photo timestamp as America/New_York date + time_et (HH:MM). */
export function toEasternDateTime(iso: string): { date: string; time_et: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`invalid timestamp: ${iso}`);
  }
  const dateFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const timeFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const date = dateFmt.format(d); // YYYY-MM-DD
  let time_et = timeFmt.format(d);
  // Some engines emit "24:xx" at midnight edge; normalize.
  if (time_et.startsWith("24:")) time_et = `00:${time_et.slice(3)}`;
  return { date, time_et };
}

function escapeCsv(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function rowToCsv(row: ConditionsRow): string {
  const rock = row.rock_c == null ? "" : String(row.rock_c);
  return [
    row.date,
    row.time_et,
    escapeCsv(row.place),
    String(row.air_c),
    String(row.rh),
    String(row.dew_c),
    rock,
    row.source_uuid,
    row.check,
  ].join(",");
}

export function buildConditionsRow(input: {
  isoTimestamp: string;
  place: string;
  air_c: number;
  rh: number;
  dew_c: number;
  rock_c?: number | null;
  source_uuid: string;
  check: DewCheckResult;
}): ConditionsRow {
  const { date, time_et } = toEasternDateTime(input.isoTimestamp);
  return {
    date,
    time_et,
    place: input.place,
    air_c: input.air_c,
    rh: input.rh,
    dew_c: input.dew_c,
    rock_c: input.rock_c ?? null,
    source_uuid: input.source_uuid,
    check: input.check,
  };
}

/** Append rows; create file with header if missing. Idempotent on source_uuid. */
export function appendConditionsCsv(
  path: string,
  rows: ConditionsRow[],
): { written: number; skipped: number } {
  mkdirSync(dirname(path), { recursive: true });
  let existing = "";
  const seen = new Set<string>();
  if (existsSync(path)) {
    existing = readFileSync(path, "utf8");
    for (const line of existing.split(/\r?\n/)) {
      if (!line || line.startsWith("date,")) continue;
      const cols = line.split(",");
      const uuid = cols[cols.length - 2];
      if (uuid) seen.add(uuid);
    }
  }

  const toWrite: string[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (seen.has(row.source_uuid)) {
      skipped += 1;
      continue;
    }
    toWrite.push(rowToCsv(row));
    seen.add(row.source_uuid);
  }

  if (!existing) {
    writeFileSync(path, `${CONDITIONS_HEADER}\n${toWrite.join("\n")}${toWrite.length ? "\n" : ""}`);
  } else if (toWrite.length) {
    const prefix = existing.endsWith("\n") ? existing : `${existing}\n`;
    writeFileSync(path, `${prefix}${toWrite.join("\n")}\n`);
  }
  return { written: toWrite.length, skipped };
}
