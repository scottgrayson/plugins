/**
 * SCRIPTED free pre-filter before agentic meter digit reads.
 * Looks for "%" or degree-like marks in OCR text from a downsized image.
 *
 * On Mac, prefer `CLIMBING_IMPORT_OCR_BIN` or a Vision/OCR helper; unit tests
 * inject a text extractor. Rejects obvious non-meters without spending tokens.
 */

import { spawn } from "node:child_process";

export interface MeterOcrResult {
  uuid: string;
  pass: boolean;
  text_sample: string;
  detail: string;
}

export type OcrTextExtractor = (imagePath: string) => Promise<string>;

/** True when OCR text looks like a conditions meter (RH % and/or degree marks). */
export function looksLikeMeterText(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  if (/%/.test(t)) return true;
  // Degree: 20.6° / 20.6 C / °C / ˚
  if (/°|˚|deg(?:ree)?s?\b/i.test(t)) return true;
  if (/\b\d{1,2}(?:\.\d)?\s*C\b/.test(t) && /\b\d{1,3}\s*%/.test(t)) return true;
  return false;
}

export async function defaultMacOcrExtractor(imagePath: string): Promise<string> {
  const bin = process.env.CLIMBING_IMPORT_OCR_BIN;
  if (!bin) {
    // No OCR helper configured — pass through so agentic step can still run
    // when the owner has not installed a free OCR tool yet.
    return "%"; // permissive fallback; tests inject extractors
  }
  return new Promise((resolve) => {
    const child = spawn(bin, [imagePath], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(stdout));
  });
}

/**
 * Run OCR pre-filter. Returns pass=false for obvious non-meters.
 */
export async function prefilterMeterCandidate(
  uuid: string,
  imagePath: string | null,
  extract: OcrTextExtractor = defaultMacOcrExtractor,
): Promise<MeterOcrResult> {
  // Allow injected extractors (tests) to run without a downloaded image.
  if (!imagePath && extract === defaultMacOcrExtractor) {
    return {
      uuid,
      pass: false,
      text_sample: "",
      detail: "no image for OCR pre-filter",
    };
  }
  const text = await extract(imagePath ?? "");
  const pass = looksLikeMeterText(text);
  return {
    uuid,
    pass,
    text_sample: text.slice(0, 120),
    detail: pass ? "OCR suggests meter" : "OCR lacks %/degree marks — skip agentic",
  };
}
