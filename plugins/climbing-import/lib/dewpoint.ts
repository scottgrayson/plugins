/**
 * SCRIPTED: Dew-point check via Magnus formula.
 * Rejects misread meter triples when reported dew diverges from air+RH.
 */

import type { ConditionsReading, DewCheck } from "./types.js";

/** Magnus-Tetens constants (°C). */
export const MAGNUS_A = 17.27;
export const MAGNUS_B = 237.7;

/**
 * Dew point (°C) from air temperature and relative humidity percent.
 * Td = b·α / (a − α) where α = ln(RH/100) + a·T/(b+T).
 */
export function dewPointC(airC: number, rhPercent: number): number {
  if (rhPercent <= 0 || rhPercent > 100) {
    throw new Error(`RH out of range: ${rhPercent}`);
  }
  const alpha =
    Math.log(rhPercent / 100) + (MAGNUS_A * airC) / (MAGNUS_B + airC);
  return (MAGNUS_B * alpha) / (MAGNUS_A - alpha);
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export interface DewCheckOptions {
  /** Absolute tolerance in °C (default 0.3). */
  toleranceC?: number;
  rockMinC?: number;
  rockMaxC?: number;
}

/**
 * Compare reported dew_c to Magnus(air, rh). Rock surface temp gets a plausibility range.
 */
export function checkConditionsReading(
  reading: ConditionsReading,
  options: DewCheckOptions = {},
): DewCheck {
  const toleranceC = options.toleranceC ?? 0.3;
  const rockMinC = options.rockMinC ?? -20;
  const rockMaxC = options.rockMaxC ?? 60;

  const computed = dewPointC(reading.air_c, reading.rh);
  const delta = Math.abs(computed - reading.dew_c);

  let rock_ok: boolean | null = null;
  if (reading.rock_c != null && !Number.isNaN(reading.rock_c)) {
    rock_ok = reading.rock_c >= rockMinC && reading.rock_c <= rockMaxC;
  }

  if (delta > toleranceC) {
    return {
      result: "reject",
      computed_dew_c: round1(computed),
      delta_c: round1(delta),
      rock_ok,
      reason: `dew delta ${round1(delta)} C exceeds tolerance ${toleranceC}`,
    };
  }

  if (rock_ok === false) {
    return {
      result: "reject",
      computed_dew_c: round1(computed),
      delta_c: round1(delta),
      rock_ok,
      reason: `rock_c ${reading.rock_c} outside [${rockMinC}, ${rockMaxC}]`,
    };
  }

  return {
    result: "pass",
    computed_dew_c: round1(computed),
    delta_c: round1(delta),
    rock_ok,
    reason: "ok",
  };
}
