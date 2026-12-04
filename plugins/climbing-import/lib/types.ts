/** Shared types for climbing-import. Coordinates appear only at runtime from Photos metadata or user config outside this repo. */

export type PlaceKind = "outdoor" | "indoor" | "mixed";

export interface PlaceCluster {
  name: string;
  /** Center latitude (user config; never committed for real places). */
  lat: number;
  /** Center longitude (user config; never committed for real places). */
  lon: number;
  /** Radius in meters. Items just over 500 m from center still count when within radius. */
  radius_m: number;
  kind: PlaceKind;
}

export interface PhotoItem {
  uuid: string;
  filename: string;
  /** ISO-8601 datetime with timezone when available. */
  date: string;
  latitude: number | null;
  longitude: number | null;
  albums: string[];
  labels: string[];
  is_screenshot: boolean;
  is_screen_recording: boolean;
  uti?: string | null;
  /** MIME / media type hint (e.g. public.movie, public.jpeg). */
  type?: string | null;
  /** Original file size in bytes when known. */
  original_size?: number | null;
  /** Source app when known (e.g. WhatsApp). */
  source_app?: string | null;
}

export type PlaceFillMethod =
  | "gps_native"
  | "nearest_neighbor"
  | "img_sequence"
  | "none";

export interface PlaceFillResult {
  uuid: string;
  latitude: number | null;
  longitude: number | null;
  method: PlaceFillMethod;
  /** 0–1 confidence for filled coordinates. */
  confidence: number;
  neighbor_uuids?: string[];
}

export type Category =
  | "session_video"
  | "conditions_photo"
  | "guide_photo"
  | "ignore"
  | "review";

export type Destination = "coach" | "guide";

export interface Classification {
  uuid: string;
  category: Category;
  destinations: Destination[];
  reasons: string[];
  /** True when timing/place/labels suggest conditions but image confirmation is still required (agentic). */
  needs_meter_confirm?: boolean;
  /** Screen recordings: extract one mid-frame for review. */
  needs_mid_frame?: boolean;
}

export interface ClusterMatch {
  uuid: string;
  cluster: PlaceCluster | null;
  distance_m: number | null;
  /** For mixed clusters: indoor vs outdoor decided from labels / Board album, not place. */
  environment: "indoor" | "outdoor" | "unknown";
}

export interface ConditionsReading {
  air_c: number;
  rh: number;
  dew_c: number;
  rock_c?: number | null;
}

export type DewCheckResult = "pass" | "reject" | "skip";

export interface DewCheck {
  result: DewCheckResult;
  computed_dew_c: number;
  delta_c: number;
  rock_ok: boolean | null;
  reason: string;
}

export interface ConditionsRow {
  date: string;
  time_et: string;
  place: string;
  air_c: number;
  rh: number;
  dew_c: number;
  rock_c: number | null;
  source_uuid: string;
  check: DewCheckResult;
}

export interface SessionGroup {
  id: string;
  name: string;
  date: string;
  location: string;
  environment: "indoor" | "outdoor" | "unknown";
  item_uuids: string[];
  tags: string[];
}

export interface ReviewItem {
  uuid: string;
  reason: string;
  /** Photos deep link / uuid pointer — prefer this over a local copy. */
  photos_ref: string;
  /** Optional path to a small downsized JPEG or single frame when unavoidable. */
  local_preview?: string | null;
}

export interface PipelineConfig {
  places_path: string;
  state_path: string;
  conditions_csv_path: string;
  review_queue_path: string;
  board_album: string;
  sends_album: string;
  sessions_album: string;
  rigs_album: string;
  neighbor_window_min: number;
  neighbor_max_separation_m: number;
  onesided_window_min: number;
  session_window_min: number;
  dew_tolerance_c: number;
  rock_temp_min_c: number;
  rock_temp_max_c: number;
  dry_run: boolean;
}

export const DEFAULT_PIPELINE_CONFIG: Omit<
  PipelineConfig,
  "places_path" | "state_path" | "conditions_csv_path" | "review_queue_path"
> = {
  board_album: "Board",
  sends_album: "Sends",
  sessions_album: "Sessions",
  rigs_album: "Rigs",
  neighbor_window_min: 30,
  neighbor_max_separation_m: 300,
  onesided_window_min: 15,
  session_window_min: 90,
  dew_tolerance_c: 0.3,
  rock_temp_min_c: -20,
  rock_temp_max_c: 60,
  dry_run: false,
};
