/**
 * SCRIPTED: Group classified items into sessions by date + place cluster.
 */

import { parseDateMs } from "./geo.js";
import { toEasternDateTime } from "./conditions-csv.js";
import type {
  Classification,
  ClusterMatch,
  PhotoItem,
  SessionGroup,
} from "./types.js";

export function groupSessions(
  items: PhotoItem[],
  classifications: Classification[],
  matches: ClusterMatch[],
): SessionGroup[] {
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
  };

  const buckets = new Map<string, Bucket>();

  for (const item of items) {
    const cls = classByUuid.get(item.uuid);
    if (!cls) continue;
    // Session groups center on session videos + conditions; guide-only stays out.
    if (cls.category !== "session_video" && cls.category !== "conditions_photo") {
      continue;
    }

    const match = matchByUuid.get(item.uuid);
    const { date } = toEasternDateTime(item.date);
    const location = match?.cluster?.name ?? "unknown";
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
      };
      buckets.set(key, bucket);
    }
    bucket.uuids.push(item.uuid);
    if (environment !== "unknown") bucket.tags.add(environment);
    if (cls.category === "session_video") bucket.tags.add("session");
    if (cls.category === "conditions_photo") bucket.tags.add("conditions");
    for (const label of item.labels) {
      const l = label.toLowerCase();
      if (l === "bouldering" || l === "rock climbing") bucket.tags.add(l.replace(/\s+/g, "-"));
    }
    // Prefer indoor if any item resolved indoor in this bucket.
    if (environment === "indoor") bucket.environment = "indoor";
    else if (bucket.environment === "unknown" && environment === "outdoor") {
      bucket.environment = "outdoor";
    }
    void itemByUuid;
  }

  const sessions: SessionGroup[] = [];
  for (const bucket of buckets.values()) {
    // Require at least one session_video to form a Practice session.
    const hasVideo = bucket.uuids.some(
      (u) => classByUuid.get(u)?.category === "session_video",
    );
    if (!hasVideo) continue;

    bucket.uuids.sort(
      (a, b) =>
        parseDateMs(itemByUuid.get(a)!.date) - parseDateMs(itemByUuid.get(b)!.date),
    );

    const placePart = bucket.location === "unknown" ? "Session" : bucket.location;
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

  return sessions.sort((a, b) => a.date.localeCompare(b.date) || a.location.localeCompare(b.location));
}
