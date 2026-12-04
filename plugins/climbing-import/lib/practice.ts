/**
 * SCRIPTED: Wrap the installed `practice-import` CLI.
 *
 * On the Mac, overnight runs inject INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET
 * into the child env only (from Keychain). practice-import then pulls
 * PRACTICE_MCP_WRITE_KEY from Infisical itself. Secrets are never written,
 * echoed, or logged by this wrapper.
 *
 * Callers pass video720 proxies (not full originals) and delete them after
 * a successful handoff (failed sessions keep proxies for retry).
 *
 * practice-import activity must be a known detector id (only "bouldering" today).
 * Indoor/outdoor is a tag, not the activity. Several videos in one CLI call still
 * become one Practice session each, named "Place date (i/n)" when --name is set.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { SessionGroup } from "./types.js";

/** Default / only detector practice-import ships today. */
export const DEFAULT_PRACTICE_ACTIVITY = "bouldering";

export interface PracticeImportArgs {
  name: string;
  date: string;
  tags: string[];
  location: string;
  activity: string;
  dryRun?: boolean;
  json?: boolean;
  /** Paths to local video720 proxies for this session (not full originals). */
  videoPaths?: string[];
  env?: NodeJS.ProcessEnv;
  /** Override binary path (default: defaultPracticeBin()). */
  bin?: string;
}

export interface PracticeImportResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  /** stderr with secret-looking values redacted. */
  stderr: string;
  dryRun: boolean;
  /** Parsed --json summary when present. */
  summary: PracticeImportSummary | null;
}

export interface PracticeImportSessionSummary {
  video: string;
  session_id: string | null;
  name: string;
  date: string;
  attempts: unknown[];
  clip_count: number;
}

export interface PracticeImportSummary {
  sessions: PracticeImportSessionSummary[];
  training_clips: unknown[];
  dry_run: boolean;
}

const KEY_ENV = "PRACTICE_MCP_WRITE_KEY";
const INFISICAL_ID = "INFISICAL_CLIENT_ID";
const INFISICAL_SECRET = "INFISICAL_CLIENT_SECRET";

const SECRET_ENV_NAMES = [KEY_ENV, INFISICAL_ID, INFISICAL_SECRET] as const;

/** Default Mac install location for practice-import (configurable via env). */
export function defaultPracticeBin(): string {
  if (process.env.CLIMBING_IMPORT_PRACTICE_BIN) {
    return process.env.CLIMBING_IMPORT_PRACTICE_BIN;
  }
  return join(
    homedir(),
    ".local",
    "share",
    "climbing-import",
    "practice-app",
    "tools",
    "practice-import",
    "bin",
    "practice-import",
  );
}

export function resolvePracticeBin(explicit?: string): string {
  if (explicit) return explicit;
  const preferred = defaultPracticeBin();
  if (existsSync(preferred)) return preferred;
  return "practice-import";
}

/** Redact secret-shaped tokens so logs never leak credentials or write keys. */
export function redactSecrets(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  let out = text;
  for (const name of SECRET_ENV_NAMES) {
    const val = env[name];
    if (val && val.length > 0) {
      out = out.split(val).join("[REDACTED]");
    }
    out = out.replace(new RegExp(`${name}=\\S+`, "g"), `${name}=[REDACTED]`);
  }
  return out;
}

/**
 * Base Practice session name for a plugin session.
 * practice-import numbers multi-video runs as "Name (i/n)" itself.
 */
export function practiceSessionBaseName(session: SessionGroup): string {
  const place =
    session.location && session.location !== "unknown"
      ? session.location
      : "Session";
  return `${place} ${session.date}`;
}

/** Expected Practice UI name when practice-import splits one CLI call into n sessions. */
export function practiceSessionDisplayName(
  baseName: string,
  indexZeroBased: number,
  total: number,
): string {
  if (total <= 1) return baseName;
  return `${baseName} (${indexZeroBased + 1}/${total})`;
}

export function environmentTag(
  environment: SessionGroup["environment"],
): string | null {
  if (environment === "indoor") return "indoor";
  if (environment === "outdoor") return "outdoor";
  return null;
}

export function buildPracticeArgv(args: PracticeImportArgs): string[] {
  const argv: string[] = [];
  argv.push("--name", args.name);
  argv.push("--date", args.date);
  if (args.tags.length) argv.push("--tags", args.tags.join(","));
  argv.push("--location", args.location);
  argv.push("--activity", args.activity);
  if (args.dryRun) argv.push("--dry-run");
  if (args.json !== false) argv.push("--json");
  for (const p of args.videoPaths ?? []) {
    argv.push(p);
  }
  return argv;
}

export function sessionToPracticeArgs(
  session: SessionGroup,
  videoPaths: string[],
  dryRun = false,
  activity: string = DEFAULT_PRACTICE_ACTIVITY,
): PracticeImportArgs {
  const tags = [...session.tags];
  const envTag = environmentTag(session.environment);
  if (envTag && !tags.includes(envTag)) tags.push(envTag);
  return {
    name: practiceSessionBaseName(session),
    date: session.date,
    tags: [...new Set(tags)].sort(),
    location: session.location,
    activity: activity.trim() || DEFAULT_PRACTICE_ACTIVITY,
    dryRun,
    json: true,
    videoPaths,
  };
}

/** Parse practice-import --json stdout (last JSON object if mixed with logs). */
export function parsePracticeImportSummary(
  stdout: string,
): PracticeImportSummary | null {
  const raw = stdout.trim();
  if (!raw) return null;
  const tryParse = (s: string): PracticeImportSummary | null => {
    try {
      const j = JSON.parse(s) as {
        sessions?: {
          video?: string;
          session_id?: string | null;
          name?: string;
          date?: string;
          attempts?: unknown[];
        }[];
        training_clips?: unknown[];
        dry_run?: boolean;
      };
      if (!Array.isArray(j.sessions)) return null;
      return {
        sessions: j.sessions.map((s) => ({
          video: String(s.video ?? ""),
          session_id: s.session_id ?? null,
          name: String(s.name ?? ""),
          date: String(s.date ?? ""),
          attempts: Array.isArray(s.attempts) ? s.attempts : [],
          clip_count: Array.isArray(s.attempts) ? s.attempts.length : 0,
        })),
        training_clips: Array.isArray(j.training_clips) ? j.training_clips : [],
        dry_run: Boolean(j.dry_run),
      };
    } catch {
      return null;
    }
  };
  const direct = tryParse(raw);
  if (direct) return direct;
  // Fallback: last {...} block in stdout
  const start = raw.lastIndexOf("{");
  if (start >= 0) return tryParse(raw.slice(start));
  return null;
}

function hasInfisicalCreds(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env[INFISICAL_ID] && env[INFISICAL_SECRET]);
}

/**
 * Invoke practice-import. Does not print or return secrets.
 * Non-dry-run requires either PRACTICE_MCP_WRITE_KEY or Infisical client creds
 * (practice-import pulls the write key from Infisical when given Infisical env).
 */
export function runPracticeImport(
  args: PracticeImportArgs,
): Promise<PracticeImportResult> {
  const env = { ...(args.env ?? process.env) };
  const dryRun = Boolean(args.dryRun);
  if (!dryRun && !env[KEY_ENV] && !hasInfisicalCreds(env)) {
    return Promise.resolve({
      ok: false,
      exitCode: 2,
      stdout: "",
      stderr: `${KEY_ENV} or ${INFISICAL_ID}/${INFISICAL_SECRET} required unless --dry-run`,
      dryRun,
      summary: null,
    });
  }

  const bin = resolvePracticeBin(args.bin);
  const argv = buildPracticeArgv(args);

  return new Promise((resolve) => {
    const child = spawn(bin, argv, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      resolve({
        ok: false,
        exitCode: null,
        stdout: redactSecrets(stdout, env),
        stderr: redactSecrets(`${stderr}\n${err.message}`, env),
        dryRun,
        summary: null,
      });
    });
    child.on("close", (code) => {
      const cleanOut = redactSecrets(stdout, env);
      resolve({
        ok: code === 0,
        exitCode: code,
        stdout: cleanOut,
        stderr: redactSecrets(stderr, env),
        dryRun,
        summary: parsePracticeImportSummary(cleanOut),
      });
    });
  });
}
