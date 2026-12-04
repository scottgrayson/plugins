/**
 * SCRIPTED: Metadata-only classification and routing.
 * Meter candidates: timing + same outdoor place is the main signal (labels secondary);
 * agentic meter read stays behind a free OCR pre-filter.
 * When unsure about a climbing video, CAPTURE (import + review) rather than ignore —
 * except mixed places without climbing / tiny videos.
 */

import { placeCountsAsClimbing } from "./clusters.js";
import { minutesBetween } from "./geo.js";
import type {
  Category,
  Classification,
  ClusterMatch,
  Destination,
  PhotoItem,
} from "./types.js";

export interface ClassifyOptions {
  sendsAlbum?: string;
  boardAlbum?: string;
  practiceAlbum?: string;
  /** Albums excluded from session import (Rigs, optionally Projects). */
  excludedAlbums?: string[];
  conditionsWindowMin?: number;
  confidentVideoBytes?: number;
  tinyVideoBytes?: number;
  tinyVideoSeconds?: number;
  /**
   * Session videos older than this (capture date) → review, not Practice.
   * Default 30. Set 0 to disable.
   */
  sessionMaxAgeDays?: number;
  /** Clock for max-age checks (tests). */
  nowMs?: number;
}

const CLIMBING_LABELS = new Set([
  "bouldering",
  "rock climbing",
  "climbing",
  "sport climbing",
  "trad climbing",
]);

/** Tight meter label list — no Machine / Appliance. */
const METER_LABELS = new Set(["dial", "timepiece", "thermometer"]);

const GUIDE_LABELS = new Set(["scenery", "landscape", "rock", "mountain", "cliff"]);

/**
 * Photos labels that mean an outdoor still is clearly not a boulder photo.
 * Uncertain labels still go to Guide (prefer capturing more over dropping).
 */
const NON_BOULDER_STILL_LABELS = [
  "vehicle",
  "car",
  "automobile",
  "truck",
  "van",
  "motorcycle",
  "engine",
  "motor",
  "food",
  "meal",
  "drink",
  "beverage",
  "document",
  "text",
  "paper",
  "receipt",
  "screenshot",
  "appliance",
  "refrigerator",
  "microwave",
  "oven",
  "dishwasher",
  "washing machine",
];

export function isClearlyNonBoulderStill(item: PhotoItem): boolean {
  if (item.is_screenshot) return true;
  const labels = lower(item.labels);
  return labels.some((l) =>
    NON_BOULDER_STILL_LABELS.some((n) => l === n || l.includes(n)),
  );
}

/** True when capture date is older than maxAgeDays (0 = disabled). */
export function isOlderThanMaxAge(
  isoDate: string,
  maxAgeDays: number,
  nowMs = Date.now(),
): boolean {
  if (!maxAgeDays || maxAgeDays <= 0) return false;
  const t = Date.parse(isoDate);
  if (!Number.isFinite(t)) return false;
  return nowMs - t > maxAgeDays * 86_400_000;
}

function lower(xs: string[]): string[] {
  return xs.map((x) => x.toLowerCase());
}

function hasAlbum(item: PhotoItem, name: string): boolean {
  return lower(item.albums).includes(name.toLowerCase());
}

function hasAnyAlbum(item: PhotoItem, names: string[]): boolean {
  const a = lower(item.albums);
  return names.some((n) => a.includes(n.toLowerCase()));
}

export function isVideo(item: PhotoItem): boolean {
  if (item.is_screen_recording) return true;
  const t = `${item.type ?? ""} ${item.uti ?? ""}`.toLowerCase();
  if (t.includes("movie") || t.includes("video") || t.includes("mpeg")) {
    return true;
  }
  return /\.(mov|mp4|m4v|avi)$/i.test(item.filename);
}

function isImage(item: PhotoItem): boolean {
  if (isVideo(item)) return false;
  const t = `${item.type ?? ""} ${item.uti ?? ""}`.toLowerCase();
  if (t.includes("image") || t.includes("jpeg") || t.includes("png") || t.includes("heic")) {
    return true;
  }
  return /\.(jpe?g|png|heic|heif|webp)$/i.test(item.filename);
}

function isPngScreenshot(item: PhotoItem): boolean {
  if (!item.is_screenshot) return false;
  const t = `${item.type ?? ""} ${item.uti ?? ""} ${item.filename}`.toLowerCase();
  return t.includes("png") || /\.png$/i.test(item.filename);
}

function sourceIsWhatsApp(item: PhotoItem): boolean {
  return (item.source_app ?? "").toLowerCase().includes("whatsapp");
}

function hasClimbingLabel(item: PhotoItem): boolean {
  return lower(item.labels).some((l) => CLIMBING_LABELS.has(l));
}

function hasOnlyRockClimbingLabel(item: PhotoItem): boolean {
  const labels = lower(item.labels).filter((l) => CLIMBING_LABELS.has(l));
  return labels.length === 1 && labels[0] === "rock climbing";
}

function hasMeterLabel(item: PhotoItem): boolean {
  return lower(item.labels).some((l) => METER_LABELS.has(l));
}

function isPracticeClip(item: PhotoItem, practiceAlbum: string): boolean {
  if (hasAlbum(item, practiceAlbum)) return true;
  return /^practice[-_]/i.test(item.filename);
}

function isTinyVideo(
  item: PhotoItem,
  tinyBytes: number,
  tinySeconds: number,
): boolean {
  if (!isVideo(item)) return false;
  const size = item.original_size ?? null;
  const dur = item.duration_s ?? null;
  if (size != null && size < tinyBytes) return true;
  if (dur != null && dur < tinySeconds) return true;
  return false;
}

function strongSecondSignal(
  item: PhotoItem,
  climbingNeighbor: boolean,
  sendsAlbum: string,
): boolean {
  return hasAlbum(item, sendsAlbum) || climbingNeighbor;
}

function outdoorPlace(match: ClusterMatch | undefined): boolean {
  return match?.cluster?.kind === "outdoor";
}

function mixedPlace(match: ClusterMatch | undefined): boolean {
  return match?.cluster?.kind === "mixed";
}

function classifyOne(
  item: PhotoItem,
  match: ClusterMatch | undefined,
  climbingNeighbor: boolean,
  nearSessionVideo: boolean,
  opts: Required<ClassifyOptions>,
): Classification {
  const reasons: string[] = [];
  const destinations: Destination[] = [];

  if (item.hidden || item.intrash) {
    return {
      uuid: item.uuid,
      category: "ignore",
      destinations: [],
      reasons: [item.hidden ? "hidden" : "in trash"],
    };
  }

  if (hasAnyAlbum(item, opts.excludedAlbums)) {
    return {
      uuid: item.uuid,
      category: "ignore",
      destinations: [],
      reasons: [`excluded album (${opts.excludedAlbums.join("/")})`],
    };
  }

  if (isPracticeClip(item, opts.practiceAlbum)) {
    return {
      uuid: item.uuid,
      category: "ignore",
      destinations: [],
      reasons: ["Practice clip skipped"],
    };
  }

  if (item.is_screen_recording) {
    return {
      uuid: item.uuid,
      category: "review",
      destinations: [],
      reasons: ["screen recording → review with mid-frame"],
      needs_mid_frame: true,
    };
  }

  // PNG screenshots with climbing labels → review (not silent ignore).
  if (item.is_screenshot && isPngScreenshot(item) && hasClimbingLabel(item)) {
    return {
      uuid: item.uuid,
      category: "review",
      destinations: [],
      reasons: ["PNG screenshot with climbing label → review"],
    };
  }

  if (item.is_screenshot) {
    const labels = lower(item.labels);
    if (
      labels.some((l) => l.includes("text") || l.includes("document")) ||
      labels.includes("map") ||
      isPngScreenshot(item)
    ) {
      return {
        uuid: item.uuid,
        category: "ignore",
        destinations: [],
        reasons: ["screenshot without climbing signal"],
      };
    }
  }

  const sends = hasAlbum(item, opts.sendsAlbum);
  if (sends) reasons.push(`album:${opts.sendsAlbum}`);

  const climbingLabel = hasClimbingLabel(item);
  if (climbingLabel) reasons.push("label:climbing");

  if (sourceIsWhatsApp(item)) {
    const signals =
      sends ||
      (climbingLabel &&
        strongSecondSignal(item, climbingNeighbor, opts.sendsAlbum)) ||
      Boolean(match?.cluster && climbingLabel);
    if (!signals) {
      return {
        uuid: item.uuid,
        category: "ignore",
        destinations: [],
        reasons: ["whatsapp without climbing signal"],
      };
    }
    return {
      uuid: item.uuid,
      category: "review",
      destinations: [],
      reasons: ["whatsapp with climbing signal → review"],
    };
  }

  // --- Videos ---
  if (isVideo(item)) {
    if (
      isOlderThanMaxAge(item.date, opts.sessionMaxAgeDays, opts.nowMs)
    ) {
      return {
        uuid: item.uuid,
        category: "review",
        destinations: [],
        reasons: [
          `capture older than ${opts.sessionMaxAgeDays}d → review (not Practice)`,
        ],
      };
    }
    if (isTinyVideo(item, opts.tinyVideoBytes, opts.tinyVideoSeconds)) {
      return {
        uuid: item.uuid,
        category: "review",
        destinations: [],
        reasons: ["tiny/short video → review"],
      };
    }

    // Mixed place without climbing label / counts_as_climbing → review only (no Practice).
    if (mixedPlace(match) && !climbingLabel && !placeCountsAsClimbing(match?.cluster ?? null)) {
      return {
        uuid: item.uuid,
        category: "review",
        destinations: [],
        reasons: ["mixed place without climbing → review only"],
      };
    }

    // Large video in outdoor place → confident session.
    const size = item.original_size ?? 0;
    if (
      outdoorPlace(match) &&
      size >= opts.confidentVideoBytes &&
      placeCountsAsClimbing(match?.cluster ?? null)
    ) {
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "in outdoor place"],
      };
    }

    const rockOnly = hasOnlyRockClimbingLabel(item);
    const strong =
      sends ||
      (climbingLabel && !rockOnly) ||
      (rockOnly && strongSecondSignal(item, climbingNeighbor, opts.sendsAlbum)) ||
      (climbingLabel && placeCountsAsClimbing(match?.cluster ?? null));

    if (strong && placeCountsAsClimbing(match?.cluster ?? null)) {
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "climbing video → Practice"],
      };
    }

    if (strong && !match?.cluster) {
      // Off-place with climbing signal → capture + review (grouped into session later).
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "off-place climbing video → capture + review"],
      };
    }

    if (sends || climbingLabel) {
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "uncertain climbing video → capture + review"],
      };
    }

    // Off-place or mixed with no label → review only (no Practice fetch).
    if (!match?.cluster || mixedPlace(match)) {
      return {
        uuid: item.uuid,
        category: "review",
        destinations: [],
        reasons: ["off-place/mixed video without label → review"],
      };
    }

    return {
      uuid: item.uuid,
      category: "review",
      destinations: [],
      reasons: ["video without clear climbing signal → review"],
    };
  }

  // --- Photos ---
  if (isImage(item) || !item.is_screenshot) {
    const meterish = hasMeterLabel(item);
    const outdoor = outdoorPlace(match);
    // Timing + same outdoor place is the main meter signal; never in mixed places.
    // Labels are secondary. Agentic confirm stays behind OCR pre-filter.
    if (
      outdoor &&
      nearSessionVideo &&
      !mixedPlace(match)
    ) {
      return {
        uuid: item.uuid,
        category: "conditions_photo",
        destinations: ["guide"],
        reasons: [
          ...reasons,
          meterish ? "meter label + outdoor timing" : "timing + outdoor place",
          "needs OCR pre-filter then agentic meter confirm",
        ],
        needs_meter_confirm: true,
        needs_meter_ocr: true,
      };
    }
    if (meterish && (outdoor || sends) && !mixedPlace(match)) {
      return {
        uuid: item.uuid,
        category: "conditions_photo",
        destinations: ["guide"],
        reasons: [...reasons, "meter label", "needs OCR pre-filter then agentic meter confirm"],
        needs_meter_confirm: true,
        needs_meter_ocr: true,
      };
    }

    if (hasOnlyRockClimbingLabel(item)) {
      if (strongSecondSignal(item, climbingNeighbor, opts.sendsAlbum)) {
        return {
          uuid: item.uuid,
          category: "guide_photo",
          destinations: ["guide"],
          reasons: [...reasons, "rock climbing + strong second signal → guide"],
        };
      }
      if (match?.cluster) {
        return {
          uuid: item.uuid,
          category: "review",
          destinations: [],
          reasons: ["rock climbing label only near cluster → review (possible hike)"],
        };
      }
      return {
        uuid: item.uuid,
        category: "ignore",
        destinations: [],
        reasons: ["rock climbing label only, no second signal"],
      };
    }

    if (
      sends ||
      (climbingLabel &&
        (match?.cluster || climbingNeighbor || hasAlbum(item, opts.sendsAlbum)))
    ) {
      destinations.push("guide");
      return {
        uuid: item.uuid,
        category: "guide_photo",
        destinations,
        reasons: [...reasons, "climbing photo → guide"],
      };
    }

    const guideish = lower(item.labels).some((l) => GUIDE_LABELS.has(l));
    if (guideish && match?.cluster) {
      return {
        uuid: item.uuid,
        category: "guide_photo",
        destinations: ["guide"],
        reasons: ["scenery near cluster → guide"],
      };
    }

    // Outdoor stills (incl. meter-only spots) that aren't meters → boulder/guide,
    // unless Photos labels clearly say non-boulder (car/engine/food/document/…).
    if (outdoor && isImage(item) && !mixedPlace(match)) {
      if (isClearlyNonBoulderStill(item)) {
        return {
          uuid: item.uuid,
          category: "ignore",
          destinations: [],
          reasons: [...reasons, "outdoor still with non-boulder labels — skip"],
        };
      }
      return {
        uuid: item.uuid,
        category: "guide_photo",
        destinations: ["guide"],
        reasons: [...reasons, "outdoor still → boulder/guide candidate"],
      };
    }

    if (item.is_screenshot) {
      return {
        uuid: item.uuid,
        category: "ignore",
        destinations: [],
        reasons: ["screenshot ignored"],
      };
    }

    return {
      uuid: item.uuid,
      category: "ignore",
      destinations: [],
      reasons: ["no climbing signal"],
    };
  }

  return {
    uuid: item.uuid,
    category: "review" satisfies Category,
    destinations: [],
    reasons: ["unclassified media type → review"],
  };
}

export function classifyItems(
  items: PhotoItem[],
  matches: ClusterMatch[],
  options: ClassifyOptions = {},
): Classification[] {
  const opts: Required<ClassifyOptions> = {
    sendsAlbum: options.sendsAlbum ?? "Sends",
    boardAlbum: options.boardAlbum ?? "Board",
    practiceAlbum: options.practiceAlbum ?? "Practice",
    excludedAlbums: options.excludedAlbums ?? ["Rigs", "Projects"],
    conditionsWindowMin: options.conditionsWindowMin ?? 45,
    confidentVideoBytes: options.confidentVideoBytes ?? 10_000_000,
    tinyVideoBytes: options.tinyVideoBytes ?? 3_000_000,
    tinyVideoSeconds: options.tinyVideoSeconds ?? 2,
    // Default 0 here so unit fixtures aren't date-sensitive; pipeline passes
    // config.session_max_age_days (default 30) via scan.ts.
    sessionMaxAgeDays: options.sessionMaxAgeDays ?? 0,
    nowMs: options.nowMs ?? Date.now(),
  };

  const matchByUuid = new Map(matches.map((m) => [m.uuid, m]));

  const provisionalClimbing = new Set<string>();
  for (const item of items) {
    if (hasAnyAlbum(item, opts.excludedAlbums)) continue;
    if (isPracticeClip(item, opts.practiceAlbum)) continue;
    if (item.is_screen_recording) continue;
    if (!isVideo(item)) continue;
    if (hasAlbum(item, opts.sendsAlbum) || hasClimbingLabel(item)) {
      provisionalClimbing.add(item.uuid);
    }
    const m = matchByUuid.get(item.uuid);
    if (
      outdoorPlace(m) &&
      (item.original_size ?? 0) >= opts.confidentVideoBytes
    ) {
      provisionalClimbing.add(item.uuid);
    }
  }

  function nearSessionVideo(item: PhotoItem): boolean {
    for (const other of items) {
      if (other.uuid === item.uuid) continue;
      if (!provisionalClimbing.has(other.uuid)) continue;
      if (minutesBetween(item.date, other.date) <= opts.conditionsWindowMin) {
        return true;
      }
    }
    return false;
  }

  function hasClimbingNeighbor(item: PhotoItem): boolean {
    return nearSessionVideo(item);
  }

  const out: Classification[] = [];
  for (const item of items) {
    out.push(
      classifyOne(
        item,
        matchByUuid.get(item.uuid),
        hasClimbingNeighbor(item),
        nearSessionVideo(item),
        opts,
      ),
    );
  }

  const climbingNow = new Set(
    out.filter((c) => c.category === "session_video").map((c) => c.uuid),
  );
  return out.map((c) => {
    if (c.category !== "review") return c;
    const item = items.find((i) => i.uuid === c.uuid);
    if (!item || !isVideo(item) || item.is_screen_recording) return c;
    // Tiny/short videos stay review — neighbor-join must not override.
    if (isTinyVideo(item, opts.tinyVideoBytes, opts.tinyVideoSeconds)) {
      return c;
    }
    if (mixedPlace(matchByUuid.get(item.uuid)) && !hasClimbingLabel(item)) {
      return c;
    }
    for (const other of items) {
      if (!climbingNow.has(other.uuid)) continue;
      if (minutesBetween(item.date, other.date) <= opts.conditionsWindowMin) {
        return {
          uuid: c.uuid,
          category: "session_video",
          destinations: ["coach"],
          reasons: [...c.reasons, "neighbor session video → capture"],
        };
      }
    }
    return c;
  });
}

/** Practice job: video720 (or mid-frame for screen-recording review). */
export function needsPracticeFetch(c: Classification): boolean {
  if (c.category === "session_video" && c.destinations.includes("coach")) {
    return true;
  }
  if (c.needs_mid_frame) return true;
  return false;
}

/**
 * Guide job: downsized JPEG via PhotoKit `image --max` (never originals) for
 * boulder/guide photos and meter candidates.
 */
export function needsGuideFetch(c: Classification): boolean {
  if (c.category === "guide_photo" && c.destinations.includes("guide")) {
    return true;
  }
  if (
    c.category === "conditions_photo" &&
    c.destinations.includes("guide") &&
    (c.needs_meter_confirm || c.needs_meter_ocr)
  ) {
    return true;
  }
  return false;
}

/** @deprecated Prefer needsPracticeFetch / needsGuideFetch. */
export function needsOriginalDownload(c: Classification): boolean {
  return needsPracticeFetch(c) || needsGuideFetch(c);
}
