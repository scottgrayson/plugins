/**
 * PhotoKit-style fetch backend (macOS).
 *
 * UNTESTED on CI / Linux: requires a real Mac + Photos library + helper binary.
 * Documented approach:
 *   1. Prefer a small Swift helper using PhotoKit (PHAsset + requestContentEditingInput
 *      / requestImageDataAndOrientation) to copy the *original* resource for one UUID.
 *   2. Fallback helper: osascript / JXA that tells Photos to export a single item by
 *      UUID to a temp directory — still prefer PhotoKit to avoid UI hangs.
 *   3. NEVER call `osxphotos export --download-missing` (drives Photos UI and hung).
 *
 * The helper path is expected at helpers/photokit-fetch.swift (or a compiled binary
 * pointed to by CLIMBING_IMPORT_PHOTOKIT_BIN). This module shells out and is clearly
 * marked untested; unit tests cover only argument construction / dry wiring.
 */

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchRequest, FetchResult, MediaFetchBackend } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
function resolvePluginRoot(): string {
  // src/fetch → ../.. ; dist/src/fetch → ../../..
  for (const rel of ["../..", "../../.."] as const) {
    const cand = join(HERE, rel);
    if (existsSync(join(cand, "package.json"))) return cand;
  }
  return join(HERE, "..", "..");
}
const PLUGIN_ROOT = resolvePluginRoot();

export interface PhotoKitFetchOptions {
  /** Compiled helper or `swift` script path. */
  helperBin?: string;
  /** Directory for downloaded originals (deleted after Practice clipping). */
  downloadDir?: string;
  /** When true, do not spawn — return a planned path only (tests). */
  dryPlan?: boolean;
}

export function defaultHelperPath(): string {
  return (
    process.env.CLIMBING_IMPORT_PHOTOKIT_BIN ??
    join(PLUGIN_ROOT, "helpers", "photokit-fetch.swift")
  );
}

export function buildHelperArgv(
  req: FetchRequest,
  downloadDir: string,
  helperBin: string,
): { bin: string; argv: string[] } {
  const out = join(downloadDir, `${req.uuid}.original`);
  if (helperBin.endsWith(".swift")) {
    return {
      bin: "swift",
      argv: [helperBin, "--uuid", req.uuid, "--out", out, "--purpose", req.purpose],
    };
  }
  return {
    bin: helperBin,
    argv: ["--uuid", req.uuid, "--out", out, "--purpose", req.purpose],
  };
}

/**
 * UNTESTED against a live Photos library. Safe to construct in unit tests with dryPlan.
 */
export class PhotoKitFetchBackend implements MediaFetchBackend {
  readonly name = "photokit";
  private readonly helperBin: string;
  private readonly downloadDir: string;
  private readonly dryPlan: boolean;

  constructor(options: PhotoKitFetchOptions = {}) {
    this.helperBin = options.helperBin ?? defaultHelperPath();
    this.downloadDir =
      options.downloadDir ??
      process.env.CLIMBING_IMPORT_DOWNLOAD_DIR ??
      join("/tmp", "climbing-import-downloads");
    this.dryPlan = Boolean(options.dryPlan);
  }

  async fetchOriginal(req: FetchRequest): Promise<FetchResult> {
    const planned = join(this.downloadDir, `${req.uuid}.original`);
    if (this.dryPlan) {
      return {
        uuid: req.uuid,
        path: planned,
        stub: false,
        detail: `photokit dryPlan → ${planned}`,
      };
    }

    const { bin, argv } = buildHelperArgv(req, this.downloadDir, this.helperBin);
    const code = await spawnExit(bin, argv);
    if (code !== 0) {
      return {
        uuid: req.uuid,
        path: null,
        stub: false,
        detail: `photokit helper exited ${code} (UNTESTED on this host)`,
      };
    }
    return {
      uuid: req.uuid,
      path: planned,
      stub: false,
      detail: "photokit helper ok (runtime Mac only)",
    };
  }

  async deleteOriginal(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch {
      // already gone
    }
  }
}

function spawnExit(bin: string, argv: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(bin, argv, { stdio: ["ignore", "pipe", "pipe"] });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code));
  });
}
