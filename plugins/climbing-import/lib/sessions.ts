/**
 * SCRIPTED: Group classified items into sessions by date + place cluster.
 * Off-place session videos join the same-day session nearest in time (≤90 min);
 * else name from Photos place name instead of "unknown".
 */

import { minutesBetween, parseDateMs } from "./geo.js";
import { toEasternDateTime } from "./conditions-csv.js";
import type {
  Classification,
  ClusterMatch,
  PhotoItem,
  SessionGroup,
} from "./types.js";

export interface GroupSessionsOptions {
  /** Max minutes to attach an off-place video to a same-day clustered session. */
  offPlaceWindowMin?: number;
}

export function groupSessions(
  items: PhotoItem[],
  classifications: Classification[],
  matches: ClusterMatch[],
  options: GroupSessionsOptions = {},
): SessionGroup[] {
  const offPlaceWindowMin = options.offPlaceWindowMin ?? 90;
  const itemByUuid = new Map(items.map((i) => [i.uuid, i]));
  const classByUuid = new Map(classifications.map((c) => [c.uuid, c]));
  const matchByUuid = new Map(matches.map((m) => [m.uuid, m]));

  type Bucket = {
    key: string;
    date: string;
    location: string;
    environment: "indoor" | "outdoor" | "unknown";
    uuids: string[];
    tags: Set<string>;
    /** Representative times of session videos already in the bucket. */
    videoTimes: number[];
  };

  const buckets = new Map<string, Bucket>();

  function locationFor(item: PhotoItem, match: ClusterMatch | undefined): string {
    if (match?.cluster?.name) return match.cluster.name;
    if (item.photos_place_name?.trim()) return item.photos_place_name.trim();
    return "unknown";
  }

  // First pass: clustered session videos + conditions create buckets.
  const deferred: string[] = [];

  for (const item of items) {
    const cls = classByUuid.get(item.uuid);
    if (!cls) continue;
    if (cls.category !== "session_video" && cls.category !== "conditions_photo") {
      continue;
    }

    const match = matchByUuid.get(item.uuid);
    const { date } = toEasternDateTime(item.date);
    const hasCluster = Boolean(match?.cluster);

    if (cls.category === "session_video" && !hasCluster) {
      deferred.push(item.uuid);
      continue;
    }

    const location = locationFor(item, match);
    const environment = match?.environment ?? "unknown";
    const key = `${date}::${location}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        date,
        location,
        environment,
        uuids: [],
        tags: new Set(),
        videoTimes: [],
      };
      buckets.set(key, bucket);
    }
    bucket.uuids.push(item.uuid);
    if (cls.category === "session_video") {
      bucket.videoTimes.push(parseDateMs(item.date));
      bucket.tags.add("session");
    }
    if (cls.category === "conditions_photo") bucket.tags.add("conditions");
    if (environment === "indoor") bucket.environment = "indoor";
    else if (bucket.environment === "unknown" && environment === "outdoor") {
      bucket.environment = "outdoor";
    }
    for (const label of item.labels) {
      const l = label.toLowerCase();
      if (l === "bouldering" || l === "rock climbing") {
        bucket.tags.add(l.replace(/\s+/g, "-"));
      }
    }
  }

  // Attach off-place session videos to nearest same-day session within window.
  for (const uuid of deferred) {
    const item = itemByUuid.get(uuid)!;
    const { date } = toEasternDateTime(item.date);
    const t = parseDateMs(item.date);
    let best: { key: string; delta: number } | null = null;
    for (const bucket of buckets.values()) {
      if (bucket.date !== date) continue;
      if (bucket.location === "unknown") continue;
      for (const vt of bucket.videoTimes) {
        const deltaMin = Math.abs(t - vt) / 60_000;
        if (deltaMin > offPlaceWindowMin) continue;
        if (!best || deltaMin < best.delta) {
          best = { key: bucket.key, delta: deltaMin };
        }
      }
    }
    if (best) {
      const bucket = buckets.get(best.key)!;
      bucket.uuids.push(uuid);
      bucket.videoTimes.push(t);
      bucket.tags.add("session");
      bucket.tags.add("off-place");
      continue;
    }

    // Else own session named from Photos place name.
    const match = matchByUuid.get(uuid);
    const location = locationFor(item, match);
    const key = `${date}::${location}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        date,
        location,
        environment: "unknown",
        uuids: [],
        tags: new Set(["session"]),
        videoTimes: [],
      };
      buckets.set(key, bucket);
    }
    bucket.uuids.push(uuid);
    bucket.videoTimes.push(t);
  }

  const sessions: SessionGroup[] = [];
  for (const bucket of buckets.values()) {
    const hasVideo = bucket.uuids.some(
      (u) => classByUuid.get(u)?.category === "session_video",
    );
    if (!hasVideo) continue;

    bucket.uuids.sort(
      (a, b) =>
        parseDateMs(itemByUuid.get(a)!.date) -
        parseDateMs(itemByUuid.get(b)!.date),
    );

    const placePart =
      bucket.location === "unknown" ? "Session" : bucket.location;
    const name = `${placePart} ${bucket.date}`;

    sessions.push({
      id: bucket.key,
      name,
      date: bucket.date,
      location: bucket.location,
      environment: bucket.environment,
      item_uuids: bucket.uuids,
      tags: [...bucket.tags].sort(),
    });
  }

  void minutesBetween;
  return sessions.sort(
    (a, b) => a.date.localeCompare(b.date) || a.location.localeCompare(b.location),
  );
}
