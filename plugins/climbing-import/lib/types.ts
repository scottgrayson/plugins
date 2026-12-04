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
  /**
   * For mixed places: when true, treat as a climbing venue for Practice routing.
   * Default false — mixed places without climbing labels stay review-only.
   * Owner decides per place in places.json (outside this repo).
   */
  counts_as_climbing?: boolean;
}

export interface PhotoItem {
  uuid: string;
  /** Prefer osxphotos `original_filename` (IMG_####); not the internal UUID filename. */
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
  /** Original file size in bytes (`original_filesize` from osxphotos). */
  original_size?: number | null;
  /** Duration in seconds when known (videos). */
  duration_s?: number | null;
  /** Source app hint (derived from imported_by / WhatsApp album). */
  source_app?: string | null;
  /** osxphotos fingerprint for dedupe. */
  fingerprint?: string | null;
  /** Photos place name when off-cluster (from osxphotos place/reverse geocode fields). */
  photos_place_name?: string | null;
  hidden?: boolean;
  intrash?: boolean;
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

/** Overnight job: Practice (session videos) or Guide (boulder + conditions photos). */
export type ImportJob = "practice" | "guide";

export interface Classification {
  uuid: string;
  category: Category;
  destinations: Destination[];
  reasons: string[];
  /** True when timing/place suggest conditions; still needs OCR pre-filter + agentic confirm. */
  needs_meter_confirm?: boolean;
  /** Run free scripted OCR pre-filter before agentic meter read. */
  needs_meter_ocr?: boolean;
  /** Screen recordings: extract one mid-frame for review. */
  needs_mid_frame?: boolean;
}

export interface ClusterMatch {
  uuid: string;
  cluster: PlaceCluster | null;
  distance_m: number | null;
  /** For mixed clusters: indoor vs outdoor from labels / Board album, not place kind alone. */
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
  review_queue_path: string;
  /**
   * Optional conditions CSV path. Default path does NOT write CSV (Coach reads
   * conditions from Guide). Library helpers remain for optional/export use.
   */
  conditions_csv_path?: string;
  /** When true and conditions_csv_path set, append dew-checked rows (off by default). */
  write_conditions_csv: boolean;
  /** Guide JSONL manifest path (guide job). */
  guide_manifest_path?: string;
  /** Long-side max for Guide PhotoKit `image --max` previews (never originals). */
  guide_image_max_px: number;
  board_album: string;
  sends_album: string;
  sessions_album: string;
  /**
   * Albums excluded for this job. Practice defaults to Rigs+Projects; Guide
   * defaults to Rigs only (Projects included until owner confirms).
   */
  excluded_albums: string[];
  practice_album: string;
  neighbor_window_min: number;
  neighbor_max_separation_m: number;
  onesided_window_min: number;
  session_window_min: number;
  conditions_window_min: number;
  /** Videos at/above this size (bytes) in an outdoor place → confident session. */
  confident_video_bytes: number;
  /** Videos under this size (bytes) → ignore/review. */
  tiny_video_bytes: number;
  /** Videos under this duration (seconds) → ignore/review. */
  tiny_video_seconds: number;
  dew_tolerance_c: number;
  rock_temp_min_c: number;
  rock_temp_max_c: number;
  /** When true, Practice is invoked with --dry-run (no live upload). */
  dry_run: boolean;
  /** When true and not dry_run, invoke practice-import for real (needs Infisical env). */
  live_practice: boolean;
  /**
   * practice-import --activity (detector id). Default "bouldering".
   * Indoor/outdoor is a tag, not the activity value.
   */
  practice_activity: string;
  /**
   * Session videos older than this many days (by capture date) go to review
   * instead of Practice. Default 30.
   */
  session_max_age_days: number;
  /** Keep failed-session 720p proxies this many days before deleting. Default 7. */
  retained_export_max_age_days: number;
  job: ImportJob;
}

/** Practice job: exclude Rigs + Projects by default (Projects still owner-confirmable). */
export const DEFAULT_PRACTICE_EXCLUDED_ALBUMS = ["Rigs", "Projects"];

/** Guide job: exclude Rigs; Projects included by default until owner confirms. */
export const DEFAULT_GUIDE_EXCLUDED_ALBUMS = ["Rigs"];

export const DEFAULT_PIPELINE_CONFIG: Omit<
  PipelineConfig,
  "places_path" | "state_path" | "review_queue_path"
> = {
  board_album: "Board",
  sends_album: "Sends",
  sessions_album: "Sessions",
  excluded_albums: [...DEFAULT_PRACTICE_EXCLUDED_ALBUMS],
  practice_album: "Practice",
  neighbor_window_min: 30,
  neighbor_max_separation_m: 300,
  onesided_window_min: 15,
  session_window_min: 90,
  conditions_window_min: 45,
  confident_video_bytes: 10_000_000,
  tiny_video_bytes: 3_000_000,
  tiny_video_seconds: 2,
  dew_tolerance_c: 0.3,
  rock_temp_min_c: -20,
  rock_temp_max_c: 60,
  dry_run: false,
  live_practice: false,
  practice_activity: "bouldering",
  session_max_age_days: 30,
  retained_export_max_age_days: 7,
  write_conditions_csv: false,
  guide_image_max_px: 1000,
  job: "practice",
};
