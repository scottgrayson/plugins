/**
 * Pluggable fetch backend for Photo originals.
 * Metadata-only classification runs first; download originals ONLY for items
 * going to Practice or needing a frame/meter read.
 *
 * Never use `osxphotos export --download-missing` (drives Photos UI and can hang).
 */

export interface FetchRequest {
  uuid: string;
  /** Why this original is needed. */
  purpose: "practice" | "meter_read" | "mid_frame" | "downscale";
}

export interface FetchResult {
  uuid: string;
  /** Local path to the downloaded original, or null if unavailable. */
  path: string | null;
  /** True when this backend is a no-op stub. */
  stub: boolean;
  detail?: string;
}

export interface MediaFetchBackend {
  readonly name: string;
  fetchOriginal(req: FetchRequest): Promise<FetchResult>;
  /** Delete a previously fetched original after clipping / meter read. */
  deleteOriginal(path: string): Promise<void>;
}
