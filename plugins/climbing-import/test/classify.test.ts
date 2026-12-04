import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { classifyItems, needsOriginalDownload } from "../lib/classify.js";
import { matchAllClusters, loadPlaces } from "../lib/clusters.js";
import { applyPlaceFills, fillMissingPlaces } from "../lib/place-fill.js";
import { normalizePhotoRecord } from "../lib/metadata.js";
import type { PhotoItem } from "../lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Works from both test/ (source) and dist/test/ (compiled). */
const PLUGIN_ROOT = HERE.includes(`${join("dist", "test")}`)
  ? join(HERE, "..", "..")
  : join(HERE, "..");
const FIXTURE = join(PLUGIN_ROOT, "test", "fixtures", "photos-basic.json");
const PLACES = join(PLUGIN_ROOT, "examples", "places.example.json");

function loadFixture(): PhotoItem[] {
  const raw = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>[];
  return raw.map((r) => normalizePhotoRecord(r));
}

describe("classifyItems fixture", () => {
  const items = loadFixture();
  const fills = fillMissingPlaces(items);
  const filled = applyPlaceFills(items, fills);
  const places = loadPlaces(PLACES);
  const matches = matchAllClusters(filled, places);
  const classifications = classifyItems(filled, matches);
  const byUuid = Object.fromEntries(classifications.map((c) => [c.uuid, c]));

  it("Sends videos → session_video for coach", () => {
    assert.equal(byUuid["vid-sends-1"].category, "session_video");
    assert.deepEqual(byUuid["vid-sends-1"].destinations, ["coach"]);
  });

  it("meter-labeled photo near session → conditions candidate needing confirm", () => {
    assert.equal(byUuid["photo-no-gps"].category, "conditions_photo");
    assert.equal(byUuid["photo-no-gps"].needs_meter_confirm, true);
    assert.equal(byUuid["photo-no-gps"].needs_meter_ocr, true);
    assert.ok(byUuid["photo-no-gps"].destinations.includes("coach"));
    assert.ok(byUuid["photo-no-gps"].destinations.includes("guide"));
  });

  it("fills no-gps from neighbors", () => {
    const fill = fills.find((f) => f.uuid === "photo-no-gps")!;
    assert.equal(fill.method, "nearest_neighbor");
    assert.ok(fill.latitude != null);
  });

  it("Rigs album excluded", () => {
    assert.equal(byUuid["rigs-skip"].category, "ignore");
  });

  it("map screenshot ignored", () => {
    assert.equal(byUuid["screenshot-map"].category, "ignore");
  });

  it("screen recording → review with mid-frame", () => {
    assert.equal(byUuid["screen-rec"].category, "review");
    assert.equal(byUuid["screen-rec"].needs_mid_frame, true);
  });

  it("WhatsApp without climbing signal ignored", () => {
    assert.equal(byUuid["whatsapp-plain"].category, "ignore");
  });

  it("Rock Climbing only near cluster → review (possible hike)", () => {
    assert.equal(byUuid["hike-rock-only"].category, "review");
  });

  it("off-cluster climbing video is captured, not ignored (size irrelevant)", () => {
    assert.equal(byUuid["offcluster-video"].category, "session_video");
    assert.deepEqual(byUuid["offcluster-video"].destinations, ["coach"]);
  });

  it("still near outdoor session becomes meter candidate (OCR filters later)", () => {
    // Timing + outdoor place is the main meter signal; scenery stills near sessions
    // are candidates until the free OCR pre-filter rejects them.
    assert.equal(byUuid["guide-rock"].category, "conditions_photo");
    assert.equal(byUuid["guide-rock"].needs_meter_ocr, true);
  });

  it("needsOriginalDownload only for practice/meter/frame", () => {
    assert.equal(needsOriginalDownload(byUuid["vid-sends-1"]), true);
    assert.equal(needsOriginalDownload(byUuid["photo-no-gps"]), true);
    assert.equal(needsOriginalDownload(byUuid["screen-rec"]), true);
    assert.equal(needsOriginalDownload(byUuid["guide-rock"]), true);
    assert.equal(needsOriginalDownload(byUuid["screenshot-map"]), false);
  });

  it("item just over 500m from center still matches when radius allows", () => {
    // Example Crag North center 40.0,-75.0 radius 800 — 40.0045 is ~500m north
    const lone: PhotoItem = {
      uuid: "farish",
      filename: "IMG_9999.HEIC",
      date: "2024-06-01T18:00:00-04:00",
      latitude: 40.0045,
      longitude: -75.0,
      albums: ["Sends"],
      labels: ["Rock"],
      is_screenshot: false,
      is_screen_recording: false,
      type: "public.heic",
    };
    const m = matchAllClusters([lone], places);
    assert.ok(m[0].cluster);
    assert.equal(m[0].cluster!.name, "Example Crag North");
    assert.ok((m[0].distance_m ?? 0) > 500);
  });
});
