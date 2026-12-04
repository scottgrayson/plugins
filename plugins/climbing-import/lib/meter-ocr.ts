/**
 * SCRIPTED free pre-filter before agentic meter digit reads.
 * Default tool: helpers/ocr-vision (Vision VNRecognizeTextRequest).
 * A candidate is a meter only when OCR finds "%" or a degree/temperature mark.
 *
 * pending=true means OCR could not run (no tool, no image, tool error) — keep
 * as "would-check" / pending OCR. Do NOT demote to guide_photo.
 * pending=false && pass=false means OCR ran and found no meter marks.
 */

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface MeterOcrResult {
  uuid: string;
  pass: boolean;
  /** False when OCR tool missing. */
  available: boolean;
  /** True when OCR did not run — treat as pending OCR / would-check. */
  pending: boolean;
  text_sample: string;
  detail: string;
}

export type OcrTextExtractor = (imagePath: string) => Promise<string>;

/** True when OCR text looks like a conditions meter (RH % and/or degree marks). */
export function looksLikeMeterText(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  if (/%/.test(t)) return true;
  if (/°|˚|deg(?:ree)?s?\b/i.test(t)) return true;
  if (/\b\d{1,2}(?:\.\d)?\s*C\b/.test(t) && /\b\d{1,3}\s*%/.test(t)) return true;
  return false;
}

/** Parse ocr-vision JSON or plain "line | line" stdout. */
export function parseOcrToolStdout(stdout: string): string {
  const raw = stdout.trim();
  if (!raw) return "";
  if (raw.startsWith("{")) {
    try {
      const j = JSON.parse(raw) as { text?: string; lines?: string[] };
      if (typeof j.text === "string") return j.text;
      if (Array.isArray(j.lines)) return j.lines.join(" | ");
    } catch {
      // fall through
    }
  }
  return raw;
}

function resolvePluginRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of ["..", "../.."] as const) {
    const cand = join(here, rel);
    if (existsSync(join(cand, "package.json"))) return cand;
  }
  return join(here, "..");
}

export function defaultOcrBin(): string | null {
  if (process.env.CLIMBING_IMPORT_OCR_BIN) {
    const p = process.env.CLIMBING_IMPORT_OCR_BIN;
    return existsSync(p) ? p : null;
  }
  const compiled = join(resolvePluginRoot(), "helpers", "ocr-vision");
  if (existsSync(compiled)) return compiled;
  return null;
}

export function ocrToolAvailable(): boolean {
  return Boolean(defaultOcrBin());
}

export async function defaultMacOcrExtractor(imagePath: string): Promise<string> {
  const bin = defaultOcrBin();
  if (!bin) {
    throw new OcrUnavailableError("no OCR tool (compile helpers/ocr-vision)");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [imagePath], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `ocr exit ${code}`));
        return;
      }
      resolve(parseOcrToolStdout(stdout));
    });
  });
}

export class OcrUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrUnavailableError";
  }
}

/**
 * Run OCR pre-filter.
 * - pass: text has % or degree marks
 * - pending: OCR did not run (no image / no tool / error) → would-check
 * - !pass && !pending: OCR ran, not a meter
 */
export async function prefilterMeterCandidate(
  uuid: string,
  imagePath: string | null,
  extract?: OcrTextExtractor,
): Promise<MeterOcrResult> {
  const useDefault = !extract;
  if (!imagePath) {
    // Missing image (plain dry-run without fetch) → pending OCR, not "not a meter".
    return {
      uuid,
      pass: false,
      available: useDefault ? ocrToolAvailable() : true,
      pending: true,
      text_sample: "",
      detail: "pending OCR — no image (would-check)",
    };
  }

  try {
    const text = await (extract ?? defaultMacOcrExtractor)(imagePath);
    const pass = looksLikeMeterText(text);
    return {
      uuid,
      pass,
      available: true,
      pending: false,
      text_sample: text.slice(0, 120),
      detail: pass
        ? "OCR suggests meter"
        : "OCR lacks %/degree marks — not a meter",
    };
  } catch (err) {
    const unavailable =
      err instanceof OcrUnavailableError ||
      (useDefault && !ocrToolAvailable());
    return {
      uuid,
      pass: false,
      available: !unavailable,
      pending: true,
      text_sample: "",
      detail: unavailable
        ? "pending OCR — tool unavailable (would-check)"
        : `pending OCR — ${err instanceof Error ? err.message : String(err)} (would-check)`,
    };
  }
}
