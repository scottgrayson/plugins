/**
 * SCRIPTED: Wrap the installed `practice-import` CLI.
 * PRACTICE_MCP_WRITE_KEY is read from the environment at call time — never written or logged.
 * Full originals never upload; callers pass 720p proxies and delete them after clipping.
 */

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
  /** Override binary name/path (default: practice-import on PATH). */
  bin?: string;
}

export interface PracticeImportResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  /** stderr with any key-looking values redacted. */
  stderr: string;
  dryRun: boolean;
}

const KEY_ENV = "PRACTICE_MCP_WRITE_KEY";

/** Redact secret-shaped tokens so logs never leak the write key. */
export function redactSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  const key = env[KEY_ENV];
  if (key && key.length > 0) {
    out = out.split(key).join("[REDACTED]");
  }
  out = out.replace(new RegExp(`${KEY_ENV}=\\S+`, "g"), `${KEY_ENV}=[REDACTED]`);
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

/**
 * Invoke practice-import. Does not print or return the raw write key.
 * Missing PRACTICE_MCP_WRITE_KEY fails closed unless dryRun.
 */
export function runPracticeImport(
  args: PracticeImportArgs,
): Promise<PracticeImportResult> {
  const env = { ...(args.env ?? process.env) };
  const dryRun = Boolean(args.dryRun);
  if (!dryRun && !env[KEY_ENV]) {
    return Promise.resolve({
      ok: false,
      exitCode: 2,
      stdout: "",
      stderr: `${KEY_ENV} is not set (required unless --dry-run)`,
      dryRun,
    });
  }

  const bin = args.bin ?? "practice-import";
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
