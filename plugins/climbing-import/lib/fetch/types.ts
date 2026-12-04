/**
 * Pluggable fetch backend for Photos media.
 * Metadata-only classification runs first; fetch media ONLY for items going to
 * Practice (720p proxy), meter/image reads, or a mid-recording frame.
 *
 * Never use `osxphotos export --download-missing` (drives Photos UI and can hang).
 * Practice clipping uses video720 — do not download full originals for clipping.
 */

export type FetchPurpose = "practice" | "meter_read" | "mid_frame" | "downscale";

export type PhotoKitMode = "original" | "image" | "video720";

export interface FetchRequest {
  uuid: string;
  /** Why media is needed. */
  purpose: FetchPurpose;
}

export interface FetchResult {
  uuid: string;
  /** Local path to the fetched media (720p / JPEG / mid-frame), or null if unavailable. */
  path: string | null;
  /** True when this backend is a no-op stub. */
  stub: boolean;
  detail?: string;
  /** Helper exit code when a spawn failed (2 usage, 3 Photos access, 4 not found, 5 timeout). */
  exitCode?: number | null;
  mode?: PhotoKitMode | "mid_frame";
}

export interface MediaFetchBackend {
  readonly name: string;
  fetchOriginal(req: FetchRequest): Promise<FetchResult>;
  /** Delete a previously fetched file after clipping / meter read / frame extract. */
  deleteOriginal(path: string): Promise<void>;
}
