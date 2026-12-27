// On-device OCR via Apple's Vision framework.
//
// Why Vision and not a bundled model: an air-gapped deployment cannot download weights on first
// run, and vendoring a Tesseract traineddata set adds ~15 MB per language to the installer. Vision
// ships with macOS, runs entirely on the device with no network access of any kind, and its
// handwriting recognition is materially better than Tesseract's — which matters when the input is a
// handwritten inspection note. Tesseract remains the backend on Linux (see ocr.ts).
//
// Reads image paths as arguments, writes one JSON object per input to stdout.

import Foundation
import Vision
import AppKit
import CoreML

struct PageResult: Encodable {
    let path: String
    let text: String
    /// Mean Vision confidence across recognized lines, 0...1. Absent when nothing was recognized.
    let confidence: Double?
    let lines: Int
    let error: String?
}

struct RecognizedLine {
    let text: String
    let confidence: Double
    let box: CGRect
}

// When the fast pass finds more lines, retain its order and fill in
// higher quality readings only for unambiguous one-to-one overlaps.
// An overlap above half the union rejects adjacent columns and split lines.
func combine(_ fast: [RecognizedLine], _ accurate: [RecognizedLine]) -> [RecognizedLine] {
    guard !accurate.isEmpty, fast.count <= 1500 else { return fast }
    var result = fast
    var pairs: [(Int, Int)] = []
    var overlaps = Array(repeating: 0, count: accurate.count)
    for (index, line) in fast.enumerated() {
        let matches = accurate.indices.filter { i in
            let a = accurate[i].box, b = line.box
            let overlap = a.intersection(b)
            guard !overlap.isNull else { return false }
            guard 3 * overlap.width * overlap.height > a.width * a.height + b.width * b.height else { return false }
            overlaps[i] += 1
            return true
        }
        guard matches.count == 1, let match = matches.first,
              accurate[match].confidence >= line.confidence,
              accurate[match].text.count * 4 >= line.text.count * 3 else { continue }
        pairs.append((index, match))
    }
    for (index, match) in pairs where overlaps[match] == 1 {
        result[index] = accurate[match]
    }
    return result
}

let recovery = ProcessInfo.processInfo.environment["BIMAX_OCR_RECOVERY"]
func recognize(path: String) -> PageResult {
    guard let image = NSImage(contentsOfFile: path),
          let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        return PageResult(path: path, text: "", confidence: nil, lines: 0, error: "could not read image")
    }

    // A cross-check against dropped lines. MEASURED 2026-09-28 on macOS 27: an `accurate` read of a
    // clean 150 dpi report returned 4 of its 8 lines — no title, no vessel tag, no 8.2 mm reading —
    // with confidence 1.0, on several runs in a row; the same binary on the same image later read
    // all 8. Nothing in the result marks the short read. So the page is also read with the `fast`
    // recognizer, a different model (~50 ms): when it finds MORE lines, `accurate` is asked once
    // more, and the read with the most lines wins, preferring `accurate` text on a tie (the fast
    // model misreads characters — "Augusl" for "August" — but it does not invent whole lines).
    func pass(_ level: VNRequestTextRecognitionLevel, retryOnCPU: Bool) throws -> [RecognizedLine] {
        let request = VNRecognizeTextRequest()
        // `accurate` over `fast`: an inspection report is read once and acted on, so a second of extra
        // compute is worth more than a misread tag number.
        request.recognitionLevel = level
        request.usesLanguageCorrection = true
        // Vision can fail while compiling an accelerated recognition model.
        // Keep its default device on the normal path and change it only on retry.
        if retryOnCPU {
            if #available(macOS 14.0, *) {
                let devices = try? request.supportedComputeStageDevices
                if let cpu = devices?[.main]?.first(where: { device in
                    if case .cpu = device { return true }
                    return false
                }) {
                    request.setComputeDevice(cpu, for: .main)
                }
            } else {
                request.usesCPUOnly = true
            }
        }
        // Vision's language models are on-device; this must never be allowed to fetch.
        if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
        try VNImageRequestHandler(cgImage: cgImage, options: [:]).perform([request])
        var found: [RecognizedLine] = []
        for observation in request.results ?? [] {
            guard let candidate = observation.topCandidates(1).first else { continue }
            found.append(RecognizedLine(text: candidate.string, confidence: Double(candidate.confidence), box: observation.boundingBox))
        }
        return found
    }

    // A transient failure of either recognizer must not discard a usable
    // result from the other. Retry accurate at most once per page.
    var failure: NSError?
    func attempt(_ level: VNRequestTextRecognitionLevel, retryOnCPU: Bool = false) -> [RecognizedLine]? {
        do { return try pass(level, retryOnCPU: retryOnCPU) }
        catch { failure = error as NSError; return nil }
    }
    let cpu = recovery == "cpu"
    let fastOnly = recovery == "fast"
    var accurate = fastOnly ? nil : attempt(.accurate, retryOnCPU: cpu)
    let quick = attempt(.fast)
    if !fastOnly && !cpu && (accurate == nil || (quick?.count ?? 0) > (accurate?.count ?? 0)) {
        if let retry = attempt(.accurate, retryOnCPU: true), retry.count > (accurate?.count ?? -1) {
            accurate = retry
        }
    }
    var best = accurate ?? []
    if let quick, quick.count > best.count { best = combine(quick, best) }
    if best.isEmpty && failure != nil {
        let detail = failure.map { "\($0.domain) (\($0.code)): \($0.localizedDescription)" }
        return PageResult(path: path, text: "", confidence: nil, lines: 0,
                          error: detail ?? "Vision could not recognize this page")
    }
    let lines = best.map { $0.text }
    let confidenceSum = best.reduce(0.0) { $0 + $1.confidence }
    return PageResult(
        path: path,
        text: lines.joined(separator: "\n"),
        confidence: lines.isEmpty ? nil : confidenceSum / Double(lines.count),
        lines: lines.count,
        error: nil
    )
}

let inputs = Array(CommandLine.arguments.dropFirst())
if inputs.isEmpty {
    FileHandle.standardError.write("usage: bimax-ocr <image> [image...]\n".data(using: .utf8)!)
    exit(2)
}

let encoder = JSONEncoder()
var failed = false
for path in inputs {
    let result = recognize(path: path)
    if result.error != nil { failed = true }
    if let data = try? encoder.encode(result), let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout) // A later page can stall in the native recognizer.
    }
}
exit(failed ? 1 : 0)
