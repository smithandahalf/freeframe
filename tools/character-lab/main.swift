import Foundation
import Vision
import ImageIO
import AVFoundation
import CryptoKit

enum Failure: Error { case usage, invalidJob, unreadable, mismatch, noAudio, voiceFailure, truncated, incomplete }
struct Job: Codable {
    let project: String, asset: String, version: String
    let spans: [[Double]]
}
struct Voice: Codable { let start: Double, end: Double, group: Int }
struct Hit: Codable { let at: Double, group: Int, mouth: Double? }
struct Report: Codable {
    let schema: Int, job: Job, seconds: Double, faces: [Hit], voices: [Voice], voiceEnabled: Bool
}
func log(_ s: String) { FileHandle.standardError.write(Data((s + "\n").utf8)) }

func readJob(_ url: URL, duration: Double) throws -> Job {
    let bytes = try Data(contentsOf: url)
    guard bytes.count < 4_000_000 else { throw Failure.invalidJob }
    let job = try JSONDecoder().decode(Job.self, from: bytes)
    guard [job.project, job.asset, job.version].allSatisfy({ !$0.isEmpty && $0.count < 150 }),
          !job.spans.isEmpty, job.spans.count <= 50000,
          job.spans.allSatisfy({$0.count == 2 && $0[0] >= 0 && $0[0] <= $0[1]}) else { throw Failure.invalidJob }
    guard job.spans.allSatisfy({$0[1] <= duration + 0.5}) else { throw Failure.mismatch }
    return job
}

// Decode the first programme audio track into an anonymous pipe, never a WAV file.
func pcm(_ asset: AVAsset) throws {
    guard let track = asset.tracks(withMediaType: .audio).first else {throw Failure.noAudio}
    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
        AVFormatIDKey:kAudioFormatLinearPCM, AVSampleRateKey:16000, AVNumberOfChannelsKey:1,
        AVLinearPCMBitDepthKey:16, AVLinearPCMIsFloatKey:false, AVLinearPCMIsBigEndianKey:false,
        AVLinearPCMIsNonInterleaved:false])
    reader.add(output)
    guard reader.startReading() else {throw Failure.unreadable}
    var cursor = 0
    while let sample = output.copyNextSampleBuffer() {
        guard let buffer = CMSampleBufferGetDataBuffer(sample) else { throw Failure.truncated }
        let n = CMBlockBufferGetDataLength(buffer)
        guard n > 0 else { continue }
        var bytes = Data(count:n)
        let status = bytes.withUnsafeMutableBytes { p in
            CMBlockBufferCopyDataBytes(buffer, atOffset:0, dataLength:n, destination:p.baseAddress!)
        }
        guard status == noErr else { throw Failure.truncated }
        let start = Int((CMSampleBufferGetPresentationTimeStamp(sample).seconds*16000).rounded())
        guard start <= cursor + 16000*600 else { throw Failure.truncated }
        if start > cursor { FileHandle.standardOutput.write(Data(count:2*(start-cursor))) }
        FileHandle.standardOutput.write(bytes.dropFirst(max(0,2*(cursor-start))))
        cursor = max(cursor,start+n/2)
    }
    guard reader.status == .completed && cursor > 0 else { throw Failure.truncated }
}

// Similarity of face crops is a way to propose groups, not proof of identity.
// Keep the reference observations only for this invocation. Never serialize them.
final class Groups {
    var refs = [VNFeaturePrintObservation]()
    func assign(_ p: VNFeaturePrintObservation, used: Set<Int>) throws -> Int? {
        var best: Float = 0.36
        var result: Int?
        for (i, ref) in refs.enumerated() where !used.contains(i) {
            var d: Float = 0
            try p.computeDistance(&d, to:ref)
            if d < best { result = i; best = d }
        }
        if let result { return result }
        guard refs.count < 512 else { return nil }
        refs.append(p)
        return refs.count-1
    }
}

func analyze(_ asset: AVAsset, job: Job) throws -> [Hit] {
    guard let track = asset.tracks(withMediaType:.video).first else { throw Failure.unreadable }
    let transform = track.preferredTransform
    let orientation: CGImagePropertyOrientation = abs(transform.b) > 0.9 ?
        (transform.b > 0 ? .right : .left) : (transform.a < 0 ? .down : .up)
    let reader = try AVAssetReader(asset:asset)
    let output = AVAssetReaderTrackOutput(track:track,outputSettings:[
        kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA])
    output.alwaysCopiesSampleData = false
    reader.add(output)
    guard reader.startReading() else { throw Failure.unreadable }
    var hits = [Hit]()
    let groups = Groups()
    var next = 0.0, last = -1.0, line = 0, mark = 0.0, skipped = 0
    let spans = job.spans.sorted { $0[0] < $1[0] }
    while let sample = output.copyNextSampleBuffer() {
        let t = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        guard t.isFinite && t >= 0 else { continue }
        last = t
        if t < next-0.00001 { continue }
        while line < spans.count && spans[line][1] < t { line += 1 }
        let nearSpeech = line < spans.count && spans[line][0] <= t + 0.4
        next = t + (nearSpeech ? 0.12 : 0.40)
        if t >= mark { log("Picture \(Int(t)) s"); mark += 60 }
        try autoreleasepool {
            guard let image = CMSampleBufferGetImageBuffer(sample) else {throw Failure.truncated}
            let detect = VNDetectFaceLandmarksRequest()
            let handler = VNImageRequestHandler(cvPixelBuffer:image,orientation:orientation,options:[:])
            try handler.perform([detect])
            var used = Set<Int>()
            for face in (detect.results ?? []).filter({$0.confidence >= 0.65 && $0.boundingBox.width > 0.035}) {
                let crop = VNGenerateImageFeaturePrintRequest()
                crop.revision = VNGenerateImageFeaturePrintRequestRevision2
                crop.regionOfInterest = face.boundingBox.intersection(CGRect(x:0,y:0,width:1,height:1))
                guard !crop.regionOfInterest.isEmpty else { continue }
                try handler.perform([crop])
                guard let p = crop.results?.first as? VNFeaturePrintObservation,
                      let group = try groups.assign(p,used:used) else { skipped += 1; continue }
                used.insert(group)
                var aperture: Double?
                if let pts = face.landmarks?.innerLips?.normalizedPoints, pts.count >= 4 {
                    let xs = pts.map { $0.x }, ys = pts.map { $0.y }
                    let width = xs.max()! - xs.min()!
                    if width > 0.05 { aperture = Double((ys.max()! - ys.min()!)/width) }
                }
                hits.append(Hit(at:t,group:group,mouth:aperture))
                if hits.count > 350000 { throw Failure.incomplete }
            }
        }
    }
    guard reader.status == .completed && last >= 0 else {throw Failure.truncated}
    if skipped > 0 { log("Unassigned face samples: \(skipped)") }
    return hits
}

func main() throws {
    let args = CommandLine.arguments
    guard args.count >= 3 else {throw Failure.usage}
    let movie = URL(fileURLWithPath: args[2])
    guard ["mov","mp4","m4v"].contains(movie.pathExtension.lowercased()) else { throw Failure.unreadable }
    let asset = AVURLAsset(url:movie)
    if args[1] == "pcm" { try pcm(asset); return }
    guard args.count == 5, ["picture","combined"].contains(args[1]) else {throw Failure.usage}
    let duration = asset.duration.seconds
    guard duration.isFinite, duration > 0 else {throw Failure.unreadable}
    let job = try readJob(URL(fileURLWithPath:args[3]), duration:duration)
    let audio = args[1] == "combined"
    let voices = audio ? try JSONDecoder().decode([Voice].self,from:FileHandle.standardInput.readDataToEndOfFile()) : []
    if audio && voices.isEmpty {throw Failure.voiceFailure}
    let hits = try analyze(asset,job:job)
    let report = Report(schema:1, job:job, seconds:duration, faces:hits, voices:voices, voiceEnabled:audio)
    let key = SymmetricKey(size:.bits256)
    let sealed = try AES.GCM.seal(JSONEncoder().encode(report), using:key)
    guard let bytes = sealed.combined else {throw Failure.incomplete}
    try bytes.write(to:URL(fileURLWithPath:args[4]), options:.withoutOverwriting)
    log("Done. \(hits.count) face samples, \(voices.count) voice turns. Save the unlock code separately.")
    log(key.withUnsafeBytes{Data($0).base64EncodedString()})
}
do { try main() } catch {
    log("Analysis stopped: \((error as? Failure).map{String(describing:$0)} ?? "check media, permissions, Vision availability and output path").")
    exit(1)
}
