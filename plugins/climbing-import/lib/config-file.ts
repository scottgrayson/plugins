/**
 * Optional ~/.config/climbing-import/config.json overlay.
 * Practice and Guide keep separate excluded_albums so Projects can stay in
 * Guide while excluded from Practice until the owner confirms.
 */

import { existsSync, readFileSync } from "node:fs";
import type { ImportJob, PipelineConfig } from "./types.js";
import {
  DEFAULT_GUIDE_EXCLUDED_ALBUMS,
  DEFAULT_PRACTICE_EXCLUDED_ALBUMS,
} from "./types.js";

export interface JobConfigSection {
  excluded_albums?: string[];
  live_practice?: boolean;
  /** practice-import --activity (default bouldering). */
  practice_activity?: string;
  session_max_age_days?: number;
}

export interface ClimbingImportConfigFile {
  /** @deprecated Prefer practice.excluded_albums / guide.excluded_albums. */
  excluded_albums?: string[];
  practice?: JobConfigSection;
  guide?: JobConfigSection;
  board_album?: string;
  sends_album?: string;
  sessions_album?: string;
  practice_album?: string;
  live_practice?: boolean;
  practice_activity?: string;
  session_max_age_days?: number;
  retained_export_max_age_days?: number;
  conditions_window_min?: number;
  confident_video_bytes?: number;
  tiny_video_bytes?: number;
  tiny_video_seconds?: number;
  write_conditions_csv?: boolean;
  guide_image_max_px?: number;
  guide_manifest_path?: string;
}

export function loadConfigFile(path: string): ClimbingImportConfigFile {
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, "utf8")) as ClimbingImportConfigFile;
  return raw && typeof raw === "object" ? raw : {};
}

export function excludedAlbumsForJob(
  file: ClimbingImportConfigFile,
  job: ImportJob,
): string[] {
  if (job === "practice") {
    return (
      file.practice?.excluded_albums ??
      file.excluded_albums ??
      [...DEFAULT_PRACTICE_EXCLUDED_ALBUMS]
    );
  }
  return file.guide?.excluded_albums ?? [...DEFAULT_GUIDE_EXCLUDED_ALBUMS];
}

export function applyConfigFile(
  config: PipelineConfig,
  file: ClimbingImportConfigFile,
  job: ImportJob = config.job,
): PipelineConfig {
  const live =
    job === "practice"
      ? (file.practice?.live_practice ??
        file.live_practice ??
        config.live_practice)
      : false;

  const practiceActivity =
    file.practice?.practice_activity ??
    file.practice_activity ??
    config.practice_activity;
  const sessionMaxAge =
    file.practice?.session_max_age_days ??
    file.session_max_age_days ??
    config.session_max_age_days;

  return {
    ...config,
    job,
    excluded_albums: excludedAlbumsForJob(file, job),
    board_album: file.board_album ?? config.board_album,
    sends_album: file.sends_album ?? config.sends_album,
    sessions_album: file.sessions_album ?? config.sessions_album,
    practice_album: file.practice_album ?? config.practice_album,
    live_practice: live,
    practice_activity: practiceActivity,
    session_max_age_days: sessionMaxAge,
    retained_export_max_age_days:
      file.retained_export_max_age_days ?? config.retained_export_max_age_days,
    conditions_window_min:
      file.conditions_window_min ?? config.conditions_window_min,
    confident_video_bytes:
      file.confident_video_bytes ?? config.confident_video_bytes,
    tiny_video_bytes: file.tiny_video_bytes ?? config.tiny_video_bytes,
    tiny_video_seconds: file.tiny_video_seconds ?? config.tiny_video_seconds,
    write_conditions_csv:
      file.write_conditions_csv ?? config.write_conditions_csv,
    guide_image_max_px: file.guide_image_max_px ?? config.guide_image_max_px,
    guide_manifest_path: file.guide_manifest_path ?? config.guide_manifest_path,
  };
}
