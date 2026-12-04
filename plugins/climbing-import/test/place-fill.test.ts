import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fillMissingPlaces } from "../lib/place-fill.js";
import type { PhotoItem } from "../lib/types.js";

function item(partial: Partial<PhotoItem> & Pick<PhotoItem, "uuid" | "filename" | "date">): PhotoItem {
  return {
    latitude: null,
    longitude: null,
    albums: [],
    labels: [],
    is_screenshot: false,
    is_screen_recording: false,
    ...partial,
  };
}

describe("fillMissingPlaces", () => {
  it("keeps native GPS", () => {
    const items = [
      item({
        uuid: "a",
        filename: "IMG_1.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40,
        longitude: -75,
      }),
    ];
    const fills = fillMissingPlaces(items);
    assert.equal(fills[0].method, "gps_native");
    assert.equal(fills[0].confidence, 1);
  });

  it("fills from before/after neighbors within 30m when <=300m apart", () => {
    const items = [
      item({
        uuid: "before",
        filename: "IMG_10.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
      }),
      item({
        uuid: "mid",
        filename: "IMG_11.HEIC",
        date: "2024-06-01T12:10:00Z",
      }),
      item({
        uuid: "after",
        filename: "IMG_12.HEIC",
        date: "2024-06-01T12:20:00Z",
        latitude: 40.0005,
        longitude: -75.0005,
      }),
    ];
    const fills = fillMissingPlaces(items);
    const mid = fills.find((f) => f.uuid === "mid")!;
    assert.equal(mid.method, "nearest_neighbor");
    assert.ok(mid.latitude != null);
    assert.ok((mid.confidence ?? 0) >= 0.85);
  });

  it("rejects before/after when neighbors are far apart", () => {
    const items = [
      item({
        uuid: "before",
        filename: "IMG_10.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
      }),
      item({
        uuid: "mid",
        filename: "IMG_11.HEIC",
        date: "2024-06-01T12:10:00Z",
      }),
      item({
        uuid: "after",
        filename: "IMG_12.HEIC",
        date: "2024-06-01T12:20:00Z",
        // ~111 km north — far beyond 300 m
        latitude: 41.0,
        longitude: -75.0,
      }),
    ];
    const fills = fillMissingPlaces(items);
    const mid = fills.find((f) => f.uuid === "mid")!;
    // May still one-sided fill from before within 15 min — mid is 10 min after before.
    assert.equal(mid.method, "nearest_neighbor");
    assert.deepEqual(mid.neighbor_uuids, ["before"]);
  });

  it("one-sided neighbor within 15 min", () => {
    const items = [
      item({
        uuid: "only",
        filename: "IMG_10.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
      }),
      item({
        uuid: "mid",
        filename: "IMG_11.HEIC",
        date: "2024-06-01T12:10:00Z",
      }),
    ];
    const fills = fillMissingPlaces(items);
    const mid = fills.find((f) => f.uuid === "mid")!;
    assert.equal(mid.method, "nearest_neighbor");
    assert.equal(mid.latitude, 40.0);
  });

  it("IMG_ sequence fallback requires close timestamps", () => {
    // Neighbor GPS is outside the 30 min window so only IMG_ fallback applies.
    const items = [
      item({
        uuid: "a",
        filename: "IMG_0100.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
      }),
      item({
        uuid: "b",
        filename: "IMG_0101.HEIC",
        date: "2024-06-01T12:45:00Z",
      }),
    ];
    const fills = fillMissingPlaces(items);
    assert.equal(fills.find((f) => f.uuid === "b")!.method, "img_sequence");
  });

  it("IMG_ next day is NOT a match", () => {
    const items = [
      item({
        uuid: "a",
        filename: "IMG_0100.HEIC",
        date: "2024-06-01T12:00:00Z",
        latitude: 40.0,
        longitude: -75.0,
      }),
      item({
        uuid: "b",
        filename: "IMG_0101.HEIC",
        date: "2024-06-02T12:00:00Z",
      }),
    ];
    const fills = fillMissingPlaces(items);
    assert.equal(fills.find((f) => f.uuid === "b")!.method, "none");
  });
});
