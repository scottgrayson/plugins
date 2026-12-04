// photokit-fetch: fetch one Photos asset by UUID via PhotoKit (downloads from iCloud if needed).
// Modes: original (asset's original file), image (JPEG, long side --max px), video720 (H.264 720p proxy).
// Tested on macOS 27 / Swift 6.2 (iCloud video + HEIC). A DispatchSemaphore on the main thread
// deadlocks; the run-loop Waiter below is required.
import Foundation
import Photos
import AppKit
import AVFoundation

func die(_ m: String, _ code: Int32 = 1) -> Never { fputs("error: \(m)\n", stderr); exit(code) }
var uuid = "", out = "", mode = "original", maxPx = 2000
var a = Array(CommandLine.arguments.dropFirst()); var i = 0
while i < a.count { let k = a[i]; let v = i + 1 < a.count ? a[i+1] : ""
  switch k { case "--uuid": uuid = v; case "--out": out = v; case "--mode": mode = v; case "--max": maxPx = Int(v) ?? 2000
  default: die("unknown arg \(k)", 2) }; i += 2 }
if uuid.isEmpty || out.isEmpty { die("usage: photokit-fetch --uuid UUID --out PATH [--mode original|image|video720] [--max 2000]", 2) }

final class Waiter { var done = false
  func signal() { done = true }
  func wait(timeout: Double = 900) { let end = Date().addingTimeInterval(timeout)
    while !done && Date() < end { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.1)) }
    if !done { die("timed out", 5) }; done = false } }
let sem = Waiter()
var status = PHAuthorizationStatus.notDetermined
PHPhotoLibrary.requestAuthorization(for: .readWrite) { s in status = s; sem.signal() }
sem.wait()
guard status == .authorized || status == .limited else { die("Photos access not granted (status \(status.rawValue))", 3) }

let ids = [uuid.contains("/") ? uuid : "\(uuid)/L0/001"]
guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil).firstObject else { die("asset not found: \(uuid)", 4) }
let outURL = URL(fileURLWithPath: out)
try? FileManager.default.removeItem(at: outURL)
let t0 = Date()
var failure: String? = nil

switch mode {
case "original":
  let res = PHAssetResource.assetResources(for: asset)
  guard let r = res.first(where: { $0.type == .video || $0.type == .photo }) ?? res.first else { die("no resource") }
  let o = PHAssetResourceRequestOptions(); o.isNetworkAccessAllowed = true
  PHAssetResourceManager.default().writeData(for: r, toFile: outURL, options: o) { e in failure = e?.localizedDescription; sem.signal() }
  sem.wait()
case "image":
  let o = PHImageRequestOptions(); o.isNetworkAccessAllowed = true; o.deliveryMode = .highQualityFormat; o.resizeMode = .fast; o.isSynchronous = true
  PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: maxPx, height: maxPx), contentMode: .aspectFit, options: o) { img, info in
    guard let img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.82]) else { failure = "no image \(String(describing: info?[PHImageErrorKey]))"; return }
    do { try jpg.write(to: outURL) } catch { failure = error.localizedDescription }
  }
case "video720":
  // Target ~1/5 of typical phone originals: 1280x720 H.264/HEVC with a bitrate cap.
  // Plain AVAssetExportPreset1280x720 alone can still emit huge files (hundreds of MB).
  guard asset.mediaType == .video else { die("not a video") }
  let o = PHVideoRequestOptions(); o.isNetworkAccessAllowed = true; o.deliveryMode = .mediumQualityFormat
  let durationSec = max(asset.duration, 1.0)
  // ~2 Mbps → ~15 MB/min; hard ceiling keeps day totals sane vs originals.
  let targetBytes = Int64(durationSec * 2_000_000.0 / 8.0)
  let preferredPresets = [
    AVAssetExportPreset1280x720,
    AVAssetExportPresetMediumQuality,
    AVAssetExportPresetLowQuality,
  ]
  let available = Set(AVAssetExportSession.allExportPresets())
  let preset = preferredPresets.first(where: { available.contains($0) }) ?? AVAssetExportPresetMediumQuality
  PHImageManager.default().requestExportSession(forVideo: asset, options: o, exportPreset: preset) { s, info in
    guard let s else { failure = "no export session \(String(describing: info?[PHImageErrorKey]))"; sem.signal(); return }
    s.outputURL = outURL
    s.outputFileType = .mp4
    s.shouldOptimizeForNetworkUse = true
    if s.supportedFileTypes.contains(.mp4) {
      // fileLengthLimit nudges the encoder toward a compact 720p proxy.
      s.fileLengthLimit = max(targetBytes, 512_000)
    }
    s.exportAsynchronously {
      if s.status != .completed {
        failure = s.error?.localizedDescription ?? "export status \(s.status.rawValue)"
      }
      sem.signal()
    }
  }
  sem.wait()
default: die("bad mode \(mode)", 2)
}
if let failure { die(failure) }
let size = (try? FileManager.default.attributesOfItem(atPath: out)[.size] as? Int) ?? 0
print("{\"uuid\":\"\(uuid)\",\"mode\":\"\(mode)\",\"bytes\":\(size),\"seconds\":\(String(format: "%.1f", Date().timeIntervalSince(t0)))}")
