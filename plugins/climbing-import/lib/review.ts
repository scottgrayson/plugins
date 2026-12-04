/**
 * SCRIPTED: Review queue JSON — questionable items with reason + Photos uuid/deep link.
 * Prefer pointer over local copy; when unavoidable, a small downsized JPEG / one frame only.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Classification, PhotoItem, ReviewItem } from "./types.js";

/** photos-redirect deep link by UUID (works when Photos is installed). */
export function photosDeepLink(uuid: string): string {
  return `photos://show?uuid=${encodeURIComponent(uuid)}`;
}

export function buildReviewQueue(
  items: PhotoItem[],
  classifications: Classification[],
  localPreviews: Map<string, string> = new Map(),
): ReviewItem[] {
  const byUuid = new Map(items.map((i) => [i.uuid, i]));
  const out: ReviewItem[] = [];
  for (const c of classifications) {
    if (c.category !== "review" && !c.reasons.some((r) => r.includes("capture + review"))) {
      // session_video that was captured with review flag still needs queue entry
      const flagged =
        c.category === "session_video" &&
        c.reasons.some((r) => /review/i.test(r));
      if (!flagged) continue;
    }
    if (c.category !== "review") {
      // Only explicit review category + flagged captures
      if (
        !(
          c.category === "session_video" &&
          c.reasons.some((r) => /review/i.test(r))
        )
      ) {
        continue;
      }
    }
    const item = byUuid.get(c.uuid);
    out.push({
      uuid: c.uuid,
      reason: c.reasons.join("; "),
      photos_ref: photosDeepLink(c.uuid),
      local_preview: localPreviews.get(c.uuid) ?? null,
    });
    void item;
  }
  return out;
}

export function writeReviewQueue(path: string, items: ReviewItem[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify({ generated_at: new Date().toISOString(), items }, null, 2)}\n`,
  );
}
