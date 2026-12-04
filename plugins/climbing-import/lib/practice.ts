/**
 * SCRIPTED: Wrap the installed `practice-import` CLI.
 *
 * On the Mac, overnight runs inject INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET
 * into the child env only (from Keychain). practice-import then pulls
 * PRACTICE_MCP_WRITE_KEY from Infisical itself. Secrets are never written,
 * echoed, or logged by this wrapper.
 *
 * Callers pass video720 proxies (not full originals) and delete them after clipping.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { SessionGroup } from "./types.js";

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
): PracticeImportArgs {
  const activity =
    session.environment === "indoor"
      ? "indoor-climbing"
      : session.environment === "outdoor"
        ? "outdoor-climbing"
        : "climbing";
  return {
    name: session.name,
    date: session.date,
    tags: session.tags,
    location: session.location,
    activity,
    dryRun,
    json: true,
    videoPaths,
  };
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
      });
    });
    child.on("close", (code) => {
      resolve({
        ok: code === 0,
        exitCode: code,
        stdout: redactSecrets(stdout, env),
        stderr: redactSecrets(stderr, env),
        dryRun,
      });
    });
  });
}
