/**
 * SCRIPTED: Metadata-only classification and routing.
 * Conditions candidates are flagged for agentic image confirmation — never timing alone.
 * When unsure about a climbing video, CAPTURE (import + review) rather than ignore.
 * No person recognition. File size does not predict whose climb it is.
 */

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
  rigsAlbum?: string;
  boardAlbum?: string;
  /** Minutes around session videos to mark conditions candidates (default 45). */
  conditionsWindowMin?: number;
}

const CLIMBING_LABELS = new Set([
  "bouldering",
  "rock climbing",
  "climbing",
  "sport climbing",
  "trad climbing",
]);

const METER_LABELS = new Set(["dial", "timepiece", "thermometer", "machine"]);

const GUIDE_LABELS = new Set(["scenery", "landscape", "rock", "mountain", "cliff"]);

function lower(xs: string[]): string[] {
  return xs.map((x) => x.toLowerCase());
}

function hasAlbum(item: PhotoItem, name: string): boolean {
  return lower(item.albums).includes(name.toLowerCase());
}

function isVideo(item: PhotoItem): boolean {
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
  return t.includes("png");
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

function inSends(item: PhotoItem, sendsAlbum: string): boolean {
  return hasAlbum(item, sendsAlbum);
}

function secondSignal(
  item: PhotoItem,
  match: ClusterMatch | undefined,
  climbingNeighbor: boolean,
  sendsAlbum: string,
): boolean {
  if (inSends(item, sendsAlbum)) return true;
  if (match?.cluster) return true;
  if (climbingNeighbor) return true;
  return false;
}

/** Stronger than cluster alone — used when the only label is 'Rock Climbing' (hike ambiguity). */
function strongSecondSignal(
  item: PhotoItem,
  climbingNeighbor: boolean,
  sendsAlbum: string,
): boolean {
  return inSends(item, sendsAlbum) || climbingNeighbor;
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

  // Rigs album: excluded from session import.
  if (hasAlbum(item, opts.rigsAlbum)) {
    return {
      uuid: item.uuid,
      category: "ignore",
      destinations: [],
      reasons: [`album:${opts.rigsAlbum} excluded from session import`],
    };
  }

  // Screen recordings → review with mid-frame.
  if (item.is_screen_recording) {
    return {
      uuid: item.uuid,
      category: "review",
      destinations: [],
      reasons: ["screen recording → review with mid-frame"],
      needs_mid_frame: true,
    };
  }

  // Text / map / blank PNG screenshots → ignore.
  if (item.is_screenshot) {
    const labels = lower(item.labels);
    if (
      labels.some((l) => l.includes("text") || l.includes("document") || l.includes("screenshot")) ||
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

  const sends = inSends(item, opts.sendsAlbum);
  if (sends) reasons.push(`album:${opts.sendsAlbum}`);

  const climbingLabel = hasClimbingLabel(item);
  if (climbingLabel) reasons.push("label:climbing");

  // WhatsApp: usually ignore; review if other climbing signals.
  if (sourceIsWhatsApp(item)) {
    const signals =
      sends ||
      (climbingLabel && secondSignal(item, match, climbingNeighbor, opts.sendsAlbum)) ||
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

  // Videos of climbing → session for Coach (Practice). Indoor and outdoor both go.
  if (isVideo(item)) {
    const rockOnly = hasOnlyRockClimbingLabel(item);
    const strong =
      sends ||
      (climbingLabel && !rockOnly) ||
      (rockOnly && strongSecondSignal(item, climbingNeighbor, opts.sendsAlbum));

    if (strong) {
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "climbing video → Practice"],
      };
    }

    // Rock Climbing only + cluster, no Sends/neighbor → capture + review (hike ambiguity).
    if (rockOnly && match?.cluster) {
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "rock climbing video near cluster → capture + review"],
      };
    }

    // Off-cluster / unsure: CAPTURE (import + flag review), do not ignore.
    if (climbingLabel || match?.cluster || climbingNeighbor) {
      return {
        uuid: item.uuid,
        category: "session_video",
        destinations: ["coach"],
        reasons: [...reasons, "uncertain climbing video → capture + review"],
      };
    }

    // No climbing signal at all on a random video.
    return {
      uuid: item.uuid,
      category: "review",
      destinations: [],
      reasons: ["video without clear climbing signal → review"],
    };
  }

  // Photos
  if (isImage(item) || item.is_screenshot === false) {
    // Conditions candidates: timing near session videos + place + labels;
    // must be confirmed by image (agentic) — never timing alone.
    const meterish = hasMeterLabel(item);
    const placeOk = Boolean(match?.cluster);
    if ((meterish && (nearSessionVideo || placeOk)) || (meterish && sends)) {
      return {
        uuid: item.uuid,
        category: "conditions_photo",
        destinations: ["coach", "guide"],
        reasons: [
          ...reasons,
          meterish ? "meter label" : "conditions candidate",
          "needs agentic meter confirm",
        ],
        needs_meter_confirm: true,
      };
    }
    // Timing near session alone is NOT enough without labels/place meter signal.
    if (nearSessionVideo && placeOk && !meterish) {
      // Could be conditions but weak — leave for review rather than auto-conditions.
      // Fall through to guide/ignore logic.
    }

    // 'Rock Climbing' alone: cluster is not enough (hikes) → review; no signal → ignore.
    // Sends or climbing neighbor is a strong second signal → guide.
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

    if (sends || (climbingLabel && secondSignal(item, match, climbingNeighbor, opts.sendsAlbum))) {
      // Climbing stills: guide by default (scenery/rock); not session video.
      destinations.push("guide");
      return {
        uuid: item.uuid,
        category: "guide_photo",
        destinations,
        reasons: [...reasons, "climbing photo → guide"],
      };
    }

    // Town / scenery with no climbing signal → ignore; weak guide labels near cluster → guide.
    const guideish = lower(item.labels).some((l) => GUIDE_LABELS.has(l));
    if (guideish && match?.cluster) {
      return {
        uuid: item.uuid,
        category: "guide_photo",
        destinations: ["guide"],
        reasons: ["scenery near cluster → guide"],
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
    rigsAlbum: options.rigsAlbum ?? "Rigs",
    boardAlbum: options.boardAlbum ?? "Board",
    conditionsWindowMin: options.conditionsWindowMin ?? 45,
  };

  const matchByUuid = new Map(matches.map((m) => [m.uuid, m]));

  // First pass: find clear climbing videos for neighbor + conditions timing.
  const provisionalClimbing = new Set<string>();
  for (const item of items) {
    if (hasAlbum(item, opts.rigsAlbum)) continue;
    if (item.is_screen_recording) continue;
    if (!isVideo(item)) continue;
    if (inSends(item, opts.sendsAlbum) || hasClimbingLabel(item)) {
      provisionalClimbing.add(item.uuid);
    }
  }

  function hasClimbingNeighbor(item: PhotoItem): boolean {
    for (const other of items) {
      if (other.uuid === item.uuid) continue;
      if (!provisionalClimbing.has(other.uuid)) continue;
      if (minutesBetween(item.date, other.date) <= opts.conditionsWindowMin) {
        return true;
      }
    }
    return false;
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

  // Promote uncertain videos that now have a classified climbing neighbor in the same window.
  const climbingNow = new Set(
    out.filter((c) => c.category === "session_video").map((c) => c.uuid),
  );
  return out.map((c) => {
    if (c.category !== "review") return c;
    const item = items.find((i) => i.uuid === c.uuid);
    if (!item || !isVideo(item) || item.is_screen_recording) return c;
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

/** Items that need a media fetch (video720 / JPEG / mid-frame) — not full originals for Practice. */
export function needsOriginalDownload(c: Classification): boolean {
  if (c.category === "session_video" && c.destinations.includes("coach")) {
    return true;
  }
  if (c.needs_meter_confirm) return true;
  if (c.needs_mid_frame) return true;
  return false;
}
