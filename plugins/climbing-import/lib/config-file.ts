/**
 * Optional ~/.config/climbing-import/config.json overlay.
 * Excluded albums and live_practice flags live here so owner decisions
 * (e.g. whether to exclude Projects) stay outside the public repo.
 */

import { existsSync, readFileSync } from "node:fs";
import type { PipelineConfig } from "./types.js";

export interface ClimbingImportConfigFile {
  excluded_albums?: string[];
  board_album?: string;
  sends_album?: string;
  sessions_album?: string;
  practice_album?: string;
  live_practice?: boolean;
  conditions_window_min?: number;
  confident_video_bytes?: number;
  tiny_video_bytes?: number;
  tiny_video_seconds?: number;
}

export function loadConfigFile(path: string): ClimbingImportConfigFile {
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, "utf8")) as ClimbingImportConfigFile;
  return raw && typeof raw === "object" ? raw : {};
}

export function applyConfigFile(
  config: PipelineConfig,
  file: ClimbingImportConfigFile,
): PipelineConfig {
  return {
    ...config,
    excluded_albums: file.excluded_albums ?? config.excluded_albums,
    board_album: file.board_album ?? config.board_album,
    sends_album: file.sends_album ?? config.sends_album,
    sessions_album: file.sessions_album ?? config.sessions_album,
    practice_album: file.practice_album ?? config.practice_album,
    live_practice: file.live_practice ?? config.live_practice,
    conditions_window_min:
      file.conditions_window_min ?? config.conditions_window_min,
    confident_video_bytes:
      file.confident_video_bytes ?? config.confident_video_bytes,
    tiny_video_bytes: file.tiny_video_bytes ?? config.tiny_video_bytes,
    tiny_video_seconds: file.tiny_video_seconds ?? config.tiny_video_seconds,
  };
}
