#!/usr/bin/env node
/**
 * climbing-import CLI — practice + guide overnight jobs sharing one Photos scan.
 * Agentic steps are reported, not executed.
 */

import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveConfig,
  runGuidePipeline,
  runPracticePipeline,
} from "./pipeline.js";
import { applyConfigFile, loadConfigFile } from "./config-file.js";
import { loadMetadataJson } from "./metadata.js";
import { fillMissingPlaces, applyPlaceFills } from "./place-fill.js";
import { loadPlaces, matchAllClusters } from "./clusters.js";
import {
  classifyItems,
  needsGuideFetch,
  needsPracticeFetch,
} from "./classify.js";
import { dedupePipeline } from "./dedupe.js";
import { checkConditionsReading, dewPointC, round1 } from "./dewpoint.js";
import { StubFetchBackend } from "./fetch/stub.js";
import { PhotoKitFetchBackend } from "./fetch/photokit.js";
import {
  DryRunAlbumBackend,
  MemoryAlbumBackend,
  OsascriptAlbumBackend,
} from "./albums.js";
import { ManifestGuideSink } from "./guide-sink.js";
import type { ImportJob } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = HERE.includes("/dist/lib")
  ? join(HERE, "..", "..")
  : join(HERE, "..");

function usage(): never {
  console.log(`Usage: climbing-import <command> [options]

Commands:
  practice --metadata JSON --places JSON [options]
      Session videos (indoor/outdoor) → Practice + Sessions album.
      Own state: ~/.config/climbing-import/state-practice.json

  guide --metadata JSON --places JSON [options]
      Guide photos + conditions meters → Guide sink (JSONL manifest for now).
      Previews via PhotoKit image --max (never originals).
      Own state: ~/.config/climbing-import/state-guide.json

  run …                 Alias for practice (compat).

  classify --metadata JSON --places JSON [--job practice|guide]
      Metadata-only classification (no downloads, no state write).

  dewcheck --air C --rh PCT --dew C [--rock C]
      Magnus dew-point check (library helper for Guide / Coach).

  fetch-plan --metadata JSON --places JSON [--job practice|guide]
      List UUIDs that would need media fetches.

Options:
  --state PATH           Job state file
  --config PATH          config.json (practice/guide excluded_albums, …)
  --review-queue PATH    Review queue JSON path
  --guide-manifest PATH  Guide JSONL manifest (guide job)
  --conditions-csv PATH  Optional CSV (off unless --write-conditions-csv)
  --write-conditions-csv Append dew-checked rows (default: off; Coach reads Guide)
  --dry-run              No state/album/manifest writes; Practice plans video paths;
                         Guide reports pending OCR / would-send (no manifest);
                         review queues go to /tmp or --out (never ~/.config)
  --out DIR              Dry-run inspection dir (review-*.json under DIR)
  --live-practice        Real practice-import when not --dry-run (Infisical env)
  --fetch stub|photokit  Fetch backend (default stub)
  --albums memory|osascript  Album backend (ignored under --dry-run; no writes)
  --query-cursor PATH    Written only on live completed/pending-cursor advances

Environment:
  CLIMBING_IMPORT_PRACTICE_BIN
  CLIMBING_IMPORT_PHOTOKIT_BIN
  CLIMBING_IMPORT_OCR_BIN
  CLIMBING_IMPORT_DOWNLOAD_DIR
  CLIMBING_IMPORT_KEYCHAIN_SERVICE
  CLIMBING_IMPORT_NODE_BIN
  INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET  (practice child only; never logged)
`);
  process.exit(2);
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  return args[i + 1];
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function defaultPaths(job: ImportJob) {
  const root = join(homedir(), ".config", "climbing-import");
  return {
    root,
    state_path: join(
      root,
      job === "guide" ? "state-guide.json" : "state-practice.json",
    ),
    review_queue_path: join(
      root,
      job === "guide" ? "review-guide.json" : "review-practice.json",
    ),
    guide_manifest_path: join(root, "guide-manifest.jsonl"),
    conditions_csv_path: join(root, "conditions.csv"),
    config_path: join(root, "config.json"),
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") usage();

  if (cmd === "run") cmd = "practice";

  if (cmd === "dewcheck") {
    const air = Number(argValue(argv, "--air"));
    const rh = Number(argValue(argv, "--rh"));
    const dew = Number(argValue(argv, "--dew"));
    const rockRaw = argValue(argv, "--rock");
    const rock = rockRaw != null ? Number(rockRaw) : null;
    if (![air, rh, dew].every(Number.isFinite)) {
      console.error("dewcheck requires --air --rh --dew numbers");
      process.exit(2);
    }
    const computed = round1(dewPointC(air, rh));
    const check = checkConditionsReading({
      air_c: air,
      rh,
      dew_c: dew,
      rock_c: rock,
    });
    console.log(JSON.stringify({ computed_dew_c: computed, check }, null, 2));
    process.exit(check.result === "pass" ? 0 : 1);
  }

  if (
    cmd === "classify" ||
    cmd === "fetch-plan" ||
    cmd === "practice" ||
    cmd === "guide"
  ) {
    const metadata = argValue(argv, "--metadata");
    const places = argValue(argv, "--places");
    if (!metadata || !places) {
      console.error(`${cmd} requires --metadata and --places`);
      process.exit(2);
    }

    const jobFlag = (argValue(argv, "--job") as ImportJob | undefined) ?? undefined;
    const job: ImportJob =
      cmd === "guide" || jobFlag === "guide" ? "guide" : "practice";
    const defaults = defaultPaths(job);
    const cfgFile = loadConfigFile(
      argValue(argv, "--config") ?? defaults.config_path,
    );

    if (cmd === "classify" || cmd === "fetch-plan") {
      const items = dedupePipeline(loadMetadataJson(metadata)).items;
      const fills = fillMissingPlaces(items);
      const filled = applyPlaceFills(items, fills);
      const placeList = loadPlaces(places);
      const matches = matchAllClusters(filled, placeList);
      let config = resolveConfig(
        {
          places_path: places,
          state_path: defaults.state_path,
          review_queue_path: defaults.review_queue_path,
          job,
        },
        job,
      );
      config = applyConfigFile(config, cfgFile, job);
      const classifications = classifyItems(filled, matches, {
        excludedAlbums: config.excluded_albums,
        practiceAlbum: config.practice_album,
      });
      if (cmd === "fetch-plan") {
        const need =
          job === "guide" ? needsGuideFetch : needsPracticeFetch;
        const plan = classifications.filter(need).map((c) => ({
          uuid: c.uuid,
          category: c.category,
          needs_meter_confirm: Boolean(c.needs_meter_confirm),
          needs_mid_frame: Boolean(c.needs_mid_frame),
          fetch:
            job === "guide"
              ? "image --max"
              : c.needs_mid_frame
                ? "mid_frame"
                : "video720",
        }));
        console.log(JSON.stringify({ job, downloads: plan }, null, 2));
        return;
      }
      console.log(
        JSON.stringify(
          { job, excluded_albums: config.excluded_albums, fills, matches, classifications },
          null,
          2,
        ),
      );
      return;
    }

    let config = resolveConfig(
      {
        places_path: places,
        state_path: argValue(argv, "--state") ?? defaults.state_path,
        review_queue_path:
          argValue(argv, "--review-queue") ?? defaults.review_queue_path,
        conditions_csv_path:
          argValue(argv, "--conditions-csv") ?? defaults.conditions_csv_path,
        guide_manifest_path:
          argValue(argv, "--guide-manifest") ?? defaults.guide_manifest_path,
        write_conditions_csv: hasFlag(argv, "--write-conditions-csv"),
        dry_run: hasFlag(argv, "--dry-run"),
        live_practice: hasFlag(argv, "--live-practice"),
        job,
      },
      job,
    );
    config = applyConfigFile(config, cfgFile, job);
    if (hasFlag(argv, "--live-practice")) config.live_practice = true;
    if (hasFlag(argv, "--dry-run")) config.dry_run = true;
    if (hasFlag(argv, "--write-conditions-csv")) {
      config.write_conditions_csv = true;
    }

    const fetchName = argValue(argv, "--fetch") ?? "stub";
    const fetch =
      fetchName === "photokit"
        ? new PhotoKitFetchBackend({
            dryPlan: config.dry_run && !(job === "practice" && config.live_practice),
            imageMaxPx: config.guide_image_max_px,
          })
        : new StubFetchBackend();

    const queryCursor =
      argValue(argv, "--query-cursor") ??
      join(defaults.root, `query-cursor-${job}.txt`);

    const outDir = argValue(argv, "--out");

    if (job === "guide") {
      const result = await runGuidePipeline(metadata, config, {
        fetch,
        guideSink: new ManifestGuideSink(
          config.guide_manifest_path ?? defaults.guide_manifest_path,
        ),
        skipStateWrite: config.dry_run,
        skipGuideHandoff: config.dry_run,
        queryCursorPath: queryCursor,
        albums: config.dry_run ? new DryRunAlbumBackend() : undefined,
        outDir,
      });
      if (config.dry_run && result.scripted.review.length) {
        console.error(
          `dry-run review (${result.scripted.review.length}) → ${result.scripted.review_path ?? "(printed only)"}`,
        );
      }
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    const albumsFlag = argValue(argv, "--albums");
    // Dry-run: never write albums, even if --albums osascript is passed.
    const albums = config.dry_run
      ? new DryRunAlbumBackend()
      : albumsFlag === "memory"
        ? new MemoryAlbumBackend()
        : albumsFlag === "osascript" ||
            (!albumsFlag && process.platform === "darwin")
          ? new OsascriptAlbumBackend(
              join(PLUGIN_ROOT, "helpers", "add-to-album.applescript"),
              false,
            )
          : new MemoryAlbumBackend();

    const result = await runPracticePipeline(metadata, config, {
      fetch,
      albums,
      preferMemoryAlbums: albumsFlag === "memory",
      skipStateWrite: config.dry_run,
      skipPractice: false,
      queryCursorPath: queryCursor,
      outDir,
    });
    if (config.dry_run && result.scripted.review.length) {
      console.error(
        `dry-run review (${result.scripted.review.length}) → ${result.scripted.review_path ?? "(printed only)"}`,
      );
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  usage();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
