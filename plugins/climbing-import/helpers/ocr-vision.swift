// ocr-vision: free Vision OCR pre-filter for conditions-meter candidates.
// Usage: ocr-vision IMAGE_PATH
// Prints one JSON object: {"text":"line1 | line2","lines":["line1","line2"]}
// Mac-tested (VNRecognizeTextRequest, accurate, no language correction).
import Foundation
import Vision

guard CommandLine.arguments.count >= 2 else {
  fputs("usage: ocr-vision IMAGE_PATH\n", stderr)
  exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = false
let handler = VNImageRequestHandler(url: url, options: [:])
do {
  try handler.perform([req])
} catch {
  fputs("error: \(error)\n", stderr)
  exit(1)
}
let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
let text = lines.joined(separator: " | ")
let payload: [String: Any] = ["text": text, "lines": lines]
guard let data = try? JSONSerialization.data(withJSONObject: payload),
      let out = String(data: data, encoding: .utf8) else {
  fputs("error: failed to encode JSON\n", stderr)
  exit(1)
}
print(out)
