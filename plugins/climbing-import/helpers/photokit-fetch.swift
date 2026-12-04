#!/usr/bin/env swift
/**
 * UNTESTED PhotoKit-style helper (macOS only).
 *
 * Intended use: download ONE original resource by Photos UUID for Practice clipping
 * or meter/mid-frame reads. Do NOT use `osxphotos export --download-missing`.
 *
 * Compile (on a Mac):
 *   swiftc -O -o photokit-fetch photokit-fetch.swift
 * Or run:
 *   swift helpers/photokit-fetch.swift --uuid UUID --out /tmp/x.original --purpose practice
 *
 * This stub prints the planned action and exits 0 so dry wiring works; a real
 * PhotoKit implementation (PHAsset fetch + requestContentEditingInput) must be
 * filled in on the owner's Mac before production use.
 */

import Foundation

var uuid: String?
var outPath: String?
var purpose: String = "practice"

var args = CommandLine.arguments.dropFirst()
while let arg = args.first {
  args = args.dropFirst()
  switch arg {
  case "--uuid":
    uuid = args.first
    args = args.dropFirst()
  case "--out":
    outPath = args.first
    args = args.dropFirst()
  case "--purpose":
    purpose = args.first ?? purpose
    args = args.dropFirst()
  default:
    fputs("unknown arg \(arg)\n", stderr)
    exit(2)
  }
}

guard let uuid, let outPath else {
  fputs("usage: photokit-fetch --uuid UUID --out PATH [--purpose practice|meter_read|mid_frame]\n", stderr)
  exit(2)
}

// UNTESTED: replace with PhotoKit fetch of original resource for `uuid`.
fputs("UNTESTED photokit stub: uuid=\(uuid) purpose=\(purpose) out=\(outPath)\n", stderr)
// Create an empty placeholder so callers can exercise deleteOriginal.
FileManager.default.createFile(atPath: outPath, contents: Data(), attributes: nil)
exit(0)
