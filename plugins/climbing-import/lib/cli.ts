#!/usr/bin/env node
/**
 * climbing-import CLI — scripted overnight pipeline entrypoint.
 * Agentic steps are reported, not executed.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { resolveConfig, runPipeline } from "./pipeline.js";
import { loadMetadataJson } from "./metadata.js";
import { fillMissingPlaces, applyPlaceFills } from "./place-fill.js";
import { loadPlaces, matchAllClusters } from "./clusters.js";
import { classifyItems, needsOriginalDownload } from "./classify.js";
import { checkConditionsReading, dewPointC, round1 } from "./dewpoint.js";
import { StubFetchBackend } from "./fetch/stub.js";
import { PhotoKitFetchBackend } from "./fetch/photokit.js";

function usage(): never {
  console.log(`Usage: climbing-import <command> [options]

Commands:
  run --metadata JSON --places JSON [options]
      SCRIPTED overnight pipeline on osxphotos-query JSON (new items only).

  classify --metadata JSON --places JSON
      Metadata-only classification (no downloads, no state write).

  dewcheck --air C --rh PCT --dew C [--rock C]
      Magnus dew-point check for a meter triple.

  fetch-plan --metadata JSON --places JSON
      List UUIDs that would need media fetches (video720 / image / mid-frame).

Options for run:
  --state PATH           Processed UUID state (default ~/.config/climbing-import/state.json)
  --conditions-csv PATH  Conditions CSV output path
  --review-queue PATH    Review queue JSON path
  --dry-run              Do not write state; Practice always dry-runs in v0.1
  --fetch stub|photokit  Fetch backend (default stub)

Environment:
  PRACTICE_MCP_WRITE_KEY   Read at Practice call time only (never logged)
  CLIMBING_IMPORT_PHOTOKIT_BIN
  CLIMBING_IMPORT_DOWNLOAD_DIR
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

function defaultPaths() {
  const root = join(homedir(), ".config", "climbing-import");
  return {
    state_path: join(root, "state.json"),
    conditions_csv_path: join(root, "conditions.csv"),
    review_queue_path: join(root, "review-queue.json"),
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") usage();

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
    console.log(
      JSON.stringify({ computed_dew_c: computed, check }, null, 2),
    );
    process.exit(check.result === "pass" ? 0 : 1);
  }

  if (cmd === "classify" || cmd === "fetch-plan" || cmd === "run") {
    const metadata = argValue(argv, "--metadata");
    const places = argValue(argv, "--places");
    if (!metadata || !places) {
      console.error(`${cmd} requires --metadata and --places`);
      process.exit(2);
    }

    if (cmd === "classify" || cmd === "fetch-plan") {
      const items = loadMetadataJson(metadata);
      const fills = fillMissingPlaces(items);
      const filled = applyPlaceFills(items, fills);
      const placeList = loadPlaces(places);
      const matches = matchAllClusters(filled, placeList);
      const classifications = classifyItems(filled, matches);
      if (cmd === "fetch-plan") {
        const plan = classifications
          .filter(needsOriginalDownload)
          .map((c) => ({
            uuid: c.uuid,
            category: c.category,
            needs_meter_confirm: Boolean(c.needs_meter_confirm),
            needs_mid_frame: Boolean(c.needs_mid_frame),
          }));
        console.log(JSON.stringify({ downloads: plan }, null, 2));
        return;
      }
      console.log(
        JSON.stringify({ fills, matches, classifications }, null, 2),
      );
      return;
    }

    const defaults = defaultPaths();
    const config = resolveConfig({
      places_path: places,
      state_path: argValue(argv, "--state") ?? defaults.state_path,
      conditions_csv_path:
        argValue(argv, "--conditions-csv") ?? defaults.conditions_csv_path,
      review_queue_path:
        argValue(argv, "--review-queue") ?? defaults.review_queue_path,
      dry_run: hasFlag(argv, "--dry-run"),
    });

    const fetchName = argValue(argv, "--fetch") ?? "stub";
    const fetch =
      fetchName === "photokit"
        ? new PhotoKitFetchBackend({ dryPlan: config.dry_run })
        : new StubFetchBackend();

    const result = await runPipeline(metadata, config, {
      fetch,
      skipStateWrite: config.dry_run,
      skipPractice: false,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  usage();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
