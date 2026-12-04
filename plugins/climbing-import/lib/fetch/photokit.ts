/**
 * PhotoKit fetch backend (macOS).
 *
 * Calls the compiled `helpers/photokit-fetch` binary (Swift PhotoKit helper).
 * The helper itself was tested on the owner's Mac (macOS 27 / Swift 6.2).
 * CI / Linux never runs the live Photos path — unit tests mock the binary.
 *
 * Modes by purpose:
 *   - practice  → video720 (do NOT fetch originals for clipping; clips are 720p)
 *   - meter_read / downscale → image (JPEG, --max long side)
 *   - mid_frame → video720 then ffmpeg mid-frame JPEG; delete the 720p proxy
 *
 * Never call `osxphotos export --download-missing`.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  FetchPurpose,
  FetchRequest,
  FetchResult,
  MediaFetchBackend,
  PhotoKitMode,
} from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));

function resolvePluginRoot(): string {
  // lib/fetch → ../.. ; dist/lib/fetch → ../../..
  for (const rel of ["../..", "../../.."] as const) {
    const cand = join(HERE, rel);
    if (existsSync(join(cand, "package.json"))) return cand;
  }
  return join(HERE, "..", "..");
}

const PLUGIN_ROOT = resolvePluginRoot();

export const HELPER_EXIT = {
  usage: 2,
  photosAccess: 3,
  notFound: 4,
  timeout: 5,
} as const;

export type SpawnRunner = (
  bin: string,
  argv: string[],
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export interface PhotoKitFetchOptions {
  /** Path to the compiled helper binary (preferred) or .swift source. */
  helperBin?: string;
  /** Directory for fetched proxies / JPEGs (deleted after use). */
  downloadDir?: string;
  /** When true, do not spawn — return a planned path only. */
  dryPlan?: boolean;
  /** Default long-side max for --mode image (default 2000). */
  imageMaxPx?: number;
  /** Injected runner for unit tests (mock binary). */
  runner?: SpawnRunner;
  /** ffmpeg binary (default: ffmpeg on PATH). */
  ffmpegBin?: string;
  /** ffprobe binary for mid-frame seek (default: ffprobe on PATH). */
  ffprobeBin?: string;
}

/** Map fetch purpose → PhotoKit helper mode. Practice never uses `original`. */
export function purposeToMode(purpose: FetchPurpose): PhotoKitMode {
  switch (purpose) {
    case "practice":
    case "mid_frame":
      return "video720";
    case "meter_read":
    case "downscale":
      return "image";
  }
}

export function outputExtension(mode: PhotoKitMode, purpose: FetchPurpose): string {
  if (purpose === "mid_frame") return ".frame.jpg";
  if (mode === "video720") return ".720.mp4";
  if (mode === "image") return ".jpg";
  return ".original";
}

export function defaultHelperPath(): string {
  if (process.env.CLIMBING_IMPORT_PHOTOKIT_BIN) {
    return process.env.CLIMBING_IMPORT_PHOTOKIT_BIN;
  }
  const compiled = join(PLUGIN_ROOT, "helpers", "photokit-fetch");
  if (existsSync(compiled)) return compiled;
  // Source is for compiling on Mac; runtime prefers the binary above.
  return compiled;
}

export function buildHelperArgv(input: {
  uuid: string;
  outPath: string;
  mode: PhotoKitMode;
  maxPx?: number;
  helperBin: string;
}): { bin: string; argv: string[] } {
  const argv = [
    "--uuid",
    input.uuid,
    "--out",
    input.outPath,
    "--mode",
    input.mode,
  ];
  if (input.mode === "image") {
    argv.push("--max", String(input.maxPx ?? 2000));
  }
  if (input.helperBin.endsWith(".swift")) {
    return { bin: "swift", argv: [input.helperBin, ...argv] };
  }
  return { bin: input.helperBin, argv };
}

export function explainHelperExit(code: number | null): string {
  if (code === null) return "helper failed to start";
  switch (code) {
    case HELPER_EXIT.usage:
      return "usage error (exit 2)";
    case HELPER_EXIT.photosAccess:
      return "Photos access not granted (exit 3)";
    case HELPER_EXIT.notFound:
      return "asset not found (exit 4)";
    case HELPER_EXIT.timeout:
      return "timed out (exit 5)";
    case 0:
      return "ok";
    default:
      return `helper exited ${code}`;
  }
}

export const defaultSpawnRunner: SpawnRunner = (bin, argv) =>
  new Promise((resolve) => {
    const child = spawn(bin, argv, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", (err) => {
      resolve({ code: null, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });

/**
 * PhotoKit backend. Live Photos requires macOS + compiled helper + Photos grant.
 * Unit tests inject `runner` to mock the binary (no empty-placeholder files).
 */
export class PhotoKitFetchBackend implements MediaFetchBackend {
  readonly name = "photokit";
  private readonly helperBin: string;
  private readonly downloadDir: string;
  private readonly dryPlan: boolean;
  private readonly imageMaxPx: number;
  private readonly runner: SpawnRunner;
  private readonly ffmpegBin: string;
  private readonly ffprobeBin: string;

  constructor(options: PhotoKitFetchOptions = {}) {
    this.helperBin = options.helperBin ?? defaultHelperPath();
    this.downloadDir =
      options.downloadDir ??
      process.env.CLIMBING_IMPORT_DOWNLOAD_DIR ??
      join("/tmp", "climbing-import-downloads");
    this.dryPlan = Boolean(options.dryPlan);
    this.imageMaxPx = options.imageMaxPx ?? 2000;
    this.runner = options.runner ?? defaultSpawnRunner;
    this.ffmpegBin = options.ffmpegBin ?? "ffmpeg";
    this.ffprobeBin = options.ffprobeBin ?? "ffprobe";
  }

  async fetchOriginal(req: FetchRequest): Promise<FetchResult> {
    mkdirSync(this.downloadDir, { recursive: true });
    const mode = purposeToMode(req.purpose);

    if (req.purpose === "mid_frame") {
      return this.fetchMidFrame(req.uuid, mode);
    }

    const outPath = join(
      this.downloadDir,
      `${req.uuid}${outputExtension(mode, req.purpose)}`,
    );

    if (this.dryPlan) {
      return {
        uuid: req.uuid,
        path: outPath,
        stub: false,
        mode,
        detail: `photokit dryPlan → ${mode} ${outPath}`,
      };
    }

    return this.runHelper(req.uuid, mode, outPath);
  }

  private async runHelper(
    uuid: string,
    mode: PhotoKitMode,
    outPath: string,
  ): Promise<FetchResult> {
    const { bin, argv } = buildHelperArgv({
      uuid,
      outPath,
      mode,
      maxPx: this.imageMaxPx,
      helperBin: this.helperBin,
    });
    const { code, stdout, stderr } = await this.runner(bin, argv);
    if (code !== 0) {
      // Do not create placeholder files on failure.
      return {
        uuid,
        path: null,
        stub: false,
        mode,
        exitCode: code,
        detail: `${explainHelperExit(code)}${stderr ? `: ${stderr.trim()}` : ""}${stdout ? ` | ${stdout.trim()}` : ""}`,
      };
    }
    if (!existsSync(outPath) && !this.dryPlan) {
      // Helper claimed success but wrote nothing — treat as failure (no stubs).
      return {
        uuid,
        path: null,
        stub: false,
        mode,
        exitCode: code,
        detail: "helper exited 0 but output file missing",
      };
    }
    return {
      uuid,
      path: outPath,
      stub: false,
      mode,
      exitCode: 0,
      detail: stdout.trim() || `photokit ${mode} ok`,
    };
  }

  /**
   * Screen recordings: fetch video720, extract one mid-duration JPEG via ffmpeg,
   * then delete the 720p proxy.
   */
  private async fetchMidFrame(
    uuid: string,
    mode: PhotoKitMode,
  ): Promise<FetchResult> {
    const proxyPath = join(this.downloadDir, `${uuid}.720.mp4`);
    const framePath = join(
      this.downloadDir,
      `${uuid}${outputExtension(mode, "mid_frame")}`,
    );

    if (this.dryPlan) {
      return {
        uuid,
        path: framePath,
        stub: false,
        mode: "mid_frame",
        detail: `photokit dryPlan → mid_frame ${framePath}`,
      };
    }

    const video = await this.runHelper(uuid, "video720", proxyPath);
    if (!video.path) {
      return {
        ...video,
        mode: "mid_frame",
        detail: `mid_frame proxy failed: ${video.detail}`,
      };
    }

    try {
      const midSec = await this.probeMidSeconds(proxyPath);
      const ff = await this.runner(this.ffmpegBin, [
        "-y",
        "-ss",
        String(midSec),
        "-i",
        proxyPath,
        "-frames:v",
        "1",
        framePath,
      ]);
      if (ff.code !== 0 || !existsSync(framePath)) {
        return {
          uuid,
          path: null,
          stub: false,
          mode: "mid_frame",
          exitCode: ff.code,
          detail: `ffmpeg mid-frame failed: ${ff.stderr.trim() || explainHelperExit(ff.code)}`,
        };
      }
      return {
        uuid,
        path: framePath,
        stub: false,
        mode: "mid_frame",
        exitCode: 0,
        detail: `mid_frame at ${midSec}s`,
      };
    } finally {
      await this.deleteOriginal(proxyPath);
    }
  }

  private async probeMidSeconds(videoPath: string): Promise<number> {
    const probed = await this.runner(this.ffprobeBin, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      videoPath,
    ]);
    const dur = Number.parseFloat((probed.stdout || "").trim());
    if (!Number.isFinite(dur) || dur <= 0) {
      // Fallback seek when ffprobe unavailable in tests/mocks.
      return 1;
    }
    return Math.max(0, dur / 2);
  }

  async deleteOriginal(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch {
      // already gone
    }
  }
}

/** Test helper: write a tiny mock "binary" script that exits with a given code. */
export function writeMockHelperScript(
  path: string,
  behavior: {
    exitCode: number;
    writeOut?: boolean;
    stdout?: string;
  },
): void {
  mkdirSync(dirname(path), { recursive: true });
  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'out=""',
    'prev=""',
    "for arg in \"$@\"; do",
    '  if [[ "$prev" == "--out" ]]; then out="$arg"; fi',
    '  prev="$arg"',
    "done",
  ];
  if (behavior.writeOut) {
    lines.push('if [[ -n "$out" ]]; then printf "mock" >"$out"; fi');
  }
  if (behavior.stdout) {
    lines.push(`echo '${behavior.stdout.replace(/'/g, "'\\''")}'`);
  }
  lines.push(`exit ${behavior.exitCode}`);
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o755 });
}
