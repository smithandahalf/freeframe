import Foundation
import Vision
import ImageIO
import CoreImage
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
// A small spatial descriptor complements Vision when a foreground object
// changes part of the crop. Keep it only with the in-memory references.
struct FaceView {
    let feature: VNFeaturePrintObservation
    let tiles: [SIMD4<Float>]

    init(_ feature: VNFeaturePrintObservation, patch: CIImage, context: CIContext) {
        self.feature = feature
        let thumb = patch.transformed(by:CGAffineTransform(scaleX:24/224.0,y:24/224.0))
        var bytes = [SIMD4<UInt8>](repeating:.zero,count:24*24)
        bytes.withUnsafeMutableBytes {
            context.render(thumb,toBitmap:$0.baseAddress!,rowBytes:96,
                           bounds:CGRect(x:0,y:0,width:24,height:24),format:.RGBA8,
                           colorSpace:CGColorSpaceCreateDeviceRGB())
        }
        var values = [SIMD4<Float>]()
        for y in 0..<6 {
            for x in 0..<6 {
                var sum = SIMD4<Float>.zero
                for j in 0..<4 {
                    for i in 0..<4 {
                        sum += SIMD4<Float>(bytes[(4*y+j)*24+4*x+i])
                    }
                }
                values.append(sum/16)
            }
        }
        tiles = values
    }

    func residual(_ other: FaceView) -> Float {
        var errors = [Float]()
        for i in tiles.indices {
            let v = tiles[i]-other.tiles[i]
            errors.append((abs(v.x)+abs(v.y)+abs(v.z))/3)
        }
        // Trim the largest discrepancies so a localized obstruction can cover
        // about 30% of the grid without dominating the comparison.
        return errors.sorted().prefix(25).reduce(0,+)/25
    }
}

struct Sample {
    let box: CGRect
    let view: FaceView
    let aperture: Double?
}

// Vision landmarks and Core Image both use bottom-left coordinates. Perform the
// rotation in oriented pixels, not normalized video coordinates.
func alignedCrop(_ face: VNFaceObservation, image: CIImage) -> CIImage {
    let box = VNImageRectForNormalizedRect(face.boundingBox, Int(image.extent.width), Int(image.extent.height))
    var center = CGPoint(x: box.midX, y: box.midY)
    var side = max(box.width, box.height) * 1.12
    var angle: CGFloat = 0
    func mean(_ region: VNFaceLandmarkRegion2D?) -> CGPoint? {
        guard let points = region?.normalizedPoints, !points.isEmpty else { return nil }
        let n = CGFloat(points.count)
        return CGPoint(x: box.minX + box.width * points.reduce(0) { $0 + $1.x } / n,
                       y: box.minY + box.height * points.reduce(0) { $0 + $1.y } / n)
    }
    if let a = mean(face.landmarks?.leftEye), let b = mean(face.landmarks?.rightEye) {
        let dx = b.x - a.x, dy = b.y - a.y
        let span = hypot(dx,dy)
        if span > 0.22 * box.width && span < 0.68 * box.width {
            angle = atan2(dx < 0 ? -dy : dy, abs(dx))
            // Limit scale and center drift under yaw or partial occlusion.
            side = min(side * 1.1, max(side * 0.9, span * 2.65))
            center.x = (center.x + (a.x+b.x)/2 + sin(angle)*side*0.12)/2
            center.y = (center.y + (a.y+b.y)/2 - cos(angle)*side*0.12)/2
        }
    }
    let transform = CGAffineTransform(translationX:112,y:112)
        .scaledBy(x:224/side,y:224/side).rotated(by:-angle)
        .translatedBy(x:-center.x,y:-center.y)
    return image.clampedToExtent().transformed(by:transform)
        .cropped(to:CGRect(x:0,y:0,width:224,height:224))
}

// Check every decoded frame, including ones skipped by Vision. A cut can
// replace an actor at exactly the same screen position between two samples.
struct CutDetector {
    private var previous = [SIMD4<UInt8>]()
    mutating func changed(_ image: CVPixelBuffer) -> Bool {
        guard CVPixelBufferLockBaseAddress(image,.readOnly) == kCVReturnSuccess else { return true }
        defer { CVPixelBufferUnlockBaseAddress(image,.readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(image) else { return true }
        let w = CVPixelBufferGetWidth(image), h = CVPixelBufferGetHeight(image)
        let stride = CVPixelBufferGetBytesPerRow(image)
        var current = [SIMD4<UInt8>]()
        current.reserveCapacity(64*36)
        for y in 0..<36 {
            let row = base.advanced(by: (2*y+1)*h/72*stride)
            for x in 0..<64 {
                current.append(row.loadUnaligned(fromByteOffset: (2*x+1)*w/128*4, as: SIMD4<UInt8>.self))
            }
        }
        defer { previous = current }
        guard !previous.isEmpty else { return true }
        var changed = 0
        for i in current.indices {
            let a = current[i], b = previous[i]
            let diff = abs(Int(a.x)-Int(b.x)) + abs(Int(a.y)-Int(b.y)) + abs(Int(a.z)-Int(b.z))
            if diff > 105 { changed += 1 }
        }
        // A cut replacing one face can change only a small part of the frame.
        return changed * 16 > current.count
    }
}

final class Groups {
    struct Track {
        var refs: [FaceView]
        var box: CGRect
        var time: Double
        var recent: VNFeaturePrintObservation?
        var observations = 1
    }
    private var tracks = [Track]()
    private var references = 0

    // A detector may start a new ID just before a clearer view returns.
    // Save only the IDs of unambiguous continuations, never extra face crops.
    private var links = [Set<Int>]()
    private var previousTime = -1.0

    // Revisit fragments only after seeing the whole cut. Never join two
    // identities observed together, even indirectly through a third group.
    func consolidate(_ hits: inout [Hit]) throws {
        var conflicts = Array(repeating:Set<Int>(),count:tracks.count)
        var frame = [Int]()
        var time = -1.0
        for h in hits {
            if h.at != time { frame.removeAll(keepingCapacity:true); time = h.at }
            for id in frame {
                conflicts[id].insert(h.group)
                conflicts[h.group].insert(id)
            }
            frame.append(h.group)
        }
        // Only attach smaller fragments directly to established identities.
        // Merged views cannot become evidence for further merges.
        let order = tracks.indices.sorted { tracks[$0].observations > tracks[$1].observations }
        var targets = Array(tracks.indices)
        for id in order {
            let fragment = tracks[id]
            guard fragment.refs.count >= 2 else { continue }
            var best: (id:Int, cost:Float)?
            var runnerUp = Float.infinity
            for anchor in order {
                let candidate = tracks[anchor]
                guard candidate.observations >= max(8,2*fragment.observations) else { break }
                guard targets[anchor] == anchor, !conflicts[anchor].contains(id) else { continue }
                var first = Float.infinity, second = Float.infinity
                for view in fragment.refs {
                    var nearest = Float.infinity
                    for ref in candidate.refs {
                        var d: Float = 0
                        try view.feature.computeDistance(&d,to:ref.feature)
                        nearest = min(nearest,d)
                    }
                    if nearest < first { second = first; first = nearest }
                    else { second = min(second,nearest) }
                }
                // One exceptional match cannot compensate for a poor second view.
                guard second < 0.42 else { continue }
                let cost = (first+second)/2
                if cost < (best?.cost ?? .infinity) {
                    runnerUp = best?.cost ?? .infinity
                    best = (anchor,cost)
                } else { runnerUp = min(runnerUp,cost) }
            }
            if let match = best, match.cost < 0.38, runnerUp - match.cost > 0.035 {
                targets[id] = match.id
                conflicts[match.id].formUnion(conflicts[id])
            }
        }
        // Reconcile only short, unattached tracks with one consistent neighbor.
        // Freeze the first-pass mapping to avoid propagating weak links.
        let stable = targets
        for id in order where stable[id] == id && tracks[id].observations < 8 {
            let neighbors = Set(links[id].map { stable[$0] })
            guard neighbors.count == 1, let anchor = neighbors.first,
                  !conflicts[anchor].contains(id) else { continue }
            if tracks[anchor].observations < 8 {
                // Two fragments must independently pick each other. Break ties
                // by ID so this cannot form a cycle or a chain.
                guard links[anchor] == [id],
                      (tracks[anchor].observations, -anchor) > (tracks[id].observations, -id)
                else { continue }
            }
            targets[id] = anchor
            conflicts[anchor].formUnion(conflicts[id])
        }
        for i in hits.indices {
            let h = hits[i]
            hits[i] = Hit(at:h.at,group:targets[h.group],mouth:h.mouth)
        }
    }

    func resetContinuity() {
        for id in tracks.indices { tracks[id].recent = nil }
    }

    func assign(_ samples: [Sample], at time: Double) throws -> [Int?] {
        defer { previousTime = time }
        guard !samples.isEmpty else { return [] }
        for id in tracks.indices where time - tracks[id].time > 0.30 {
            tracks[id].recent = nil
        }
        var neighbors = Array(repeating:[Int](),count:samples.count)
        var successors = [Int:Int]()
        var edges = [(score:Float, index:Int, id:Int, distance:Float)]()
        for (index, sample) in samples.enumerated() {
            for (id, track) in tracks.enumerated() {
                var distance = Float.infinity
                let detachedFragment = track.observations < 8 && track.recent == nil
                var support = 0
                var closeView = false
                var compatible = false
                for ref in track.refs {
                    var d: Float = 0
                    try sample.view.feature.computeDistance(&d, to:ref.feature)
                    let checkShort = detachedFragment && d < 0.36
                    if (track.recent == nil && d < 0.40) || checkShort || (support < 2 && d < 0.56 && track.observations >= 4) {
                        let residual = sample.view.residual(ref)
                        if d < 0.40 && residual < 30 { compatible = true }
                        if checkShort && residual < 6 { closeView = true }
                        // Tolerate slightly larger tile differences only when
                        // the whole crop agrees. Two separate views must vote.
                        if track.observations >= 4 && (residual < 9 || (d < 0.45 && residual < 12)) {
                            support += 1
                        }
                    }
                    distance = min(distance,d)
                }
                var score = support >= 2 ? distance - 0.14 : distance
                let overlap = sample.box.intersection(track.box)
                let area = overlap.isNull ? 0 : overlap.width * overlap.height
                let iou = area / (sample.box.width*sample.box.height + track.box.width*track.box.height - area)
                if let recent = track.recent, iou > 0.45 {
                    var step: Float = 0
                    try sample.view.feature.computeDistance(&step, to:recent)
                    score = min(score, step - 0.23 * Float(iou))
                    if track.time == previousTime && time - previousTime < 0.20 &&
                        step < 0.56 && iou > 0.50 {
                        neighbors[index].append(id)
                        successors[id,default:0] += 1
                    }
                }
                // A new fragment has little support. Require stronger evidence
                // to link it across a cut than to continue an established track.
                // Do not let a borderline feature score seed a different actor
                // into an established gallery when all visible tiles disagree.
                let uncertain = track.recent == nil && !compatible && support < 2
                let limit: Float = detachedFragment && !closeView ? 0.27 : (uncertain ? 0.34 : 0.40)
                if score < limit { edges.append((score,index,id,distance)) }
            }
        }
        // Resolve strongest matches first. Each group can appear only once per frame.
        var result = [Int?](repeating:nil,count:samples.count)
        var used = Set<Int>()
        for edge in edges.sorted(by: { $0.score < $1.score }) {
            let i = edge.index, id = edge.id
            guard result[i] == nil, used.insert(id).inserted else { continue }
            result[i] = id
            tracks[id].observations += 1
            tracks[id].box = samples[i].box
            tracks[id].time = time
            tracks[id].recent = samples[i].view.feature
            if references < 512 && tracks[id].refs.count < 8 &&
                edge.distance > 0.20 && edge.distance < 0.45 {
                tracks[id].refs.append(samples[i].view)
                references += 1
            }
        }
        for i in samples.indices where result[i] == nil && tracks.count < 512 {
            // Preserve capacity for distinct identities by evicting a secondary
            // view from the largest gallery before admitting a new identity.
            if references == 512, let donor = tracks.indices.max(by: {
                tracks[$0].refs.count < tracks[$1].refs.count
            }) {
                tracks[donor].refs.removeLast()
                references -= 1
            }
            result[i] = tracks.count
            let sample = samples[i]
            links.append([])
            tracks.append(Track(refs:[sample.view],box:sample.box,time:time,recent:sample.view.feature))
            references += 1
        }
        // A fork or crossing is ambiguous, even if assignment resolved it.
        for (index, candidates) in neighbors.enumerated() {
            guard candidates.count == 1, let old = candidates.first,
                  successors[old] == 1, !used.contains(old), let new = result[index] else { continue }
            links[old].insert(new)
            links[new].insert(old)
        }
        return result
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
    #if CHARACTER_LAB_REFERENCES
    // Private pipe only. Keep biometric vectors out of ordinary reports and logs.
    var prints = [Data]()
    #endif
    var hits = [Hit]()
    let groups = Groups()
    #if CHARACTER_LAB_FIXTURE
    var centers = [CGPoint]()
    #endif
    let context = CIContext(options:[.cacheIntermediates:false])
    var cuts = CutDetector()
    var next = 0.0, last = -1.0, line = 0, mark = 0.0, skipped = 0
    let spans = job.spans.sorted { $0[0] < $1[0] }
    while let sample = output.copyNextSampleBuffer() {
        let t = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        guard t.isFinite && t >= 0 else { continue }
        last = t
        guard let image = CMSampleBufferGetImageBuffer(sample) else { throw Failure.truncated }
        if cuts.changed(image) { groups.resetContinuity() }
        if t < next-0.00001 { continue }
        while line < spans.count && spans[line][1] < t { line += 1 }
        let nearSpeech = line < spans.count && spans[line][0] <= t + 0.4
        next = t + (nearSpeech ? 0.12 : 0.40)
        if t >= mark { log("Picture \(Int(t)) s"); mark += 60 }
        try autoreleasepool {
            let detect = VNDetectFaceLandmarksRequest()
            let handler = VNImageRequestHandler(cvPixelBuffer:image,orientation:orientation,options:[:])
            try handler.perform([detect])
            var samples = [Sample]()
            let oriented = CIImage(cvPixelBuffer:image).oriented(orientation)
            let candidates = (detect.results ?? []).filter { $0.confidence >= 0.65 && $0.boundingBox.width > 0.035 }
            for face in candidates.sorted(by: { $0.boundingBox.midX < $1.boundingBox.midX }) {
                let crop = VNGenerateImageFeaturePrintRequest()
                crop.revision = VNGenerateImageFeaturePrintRequestRevision2
                let patch = alignedCrop(face,image:oriented)
                try VNImageRequestHandler(ciImage:patch,options:[:]).perform([crop])
                guard let p = crop.results?.first as? VNFeaturePrintObservation else { skipped += 1; continue }
                var aperture: Double?
                if let pts = face.landmarks?.innerLips?.normalizedPoints, pts.count >= 4 {
                    let xs = pts.map { $0.x }, ys = pts.map { $0.y }
                    let width = xs.max()! - xs.min()!
                    if width > 0.05 { aperture = Double((ys.max()! - ys.min()!)/width) }
                }
                samples.append(Sample(box:face.boundingBox,view:FaceView(p,patch:patch,context:context),aperture:aperture))
            }
            let ids = try groups.assign(samples,at:t)
            for (sample, id) in zip(samples,ids) {
                guard let group = id else { skipped += 1; continue }
                let aperture = sample.aperture
                #if CHARACTER_LAB_FIXTURE
                centers.append(CGPoint(x:sample.box.midX,y:sample.box.midY))
                #endif
                #if CHARACTER_LAB_REFERENCES
                guard sample.view.feature.elementType == .float else { throw Failure.incomplete }
                prints.append(sample.view.feature.data)
                #endif
                hits.append(Hit(at:t,group:group,mouth:aperture))
                if hits.count > 350000 { throw Failure.incomplete }
            }
        }
    }
    guard reader.status == .completed && last >= 0 else {throw Failure.truncated}
    if skipped > 0 { log("Unassigned face samples: \(skipped)") }
    try groups.consolidate(&hits)
    #if CHARACTER_LAB_FIXTURE
    for (hit,center) in zip(hits,centers) {
        print(hit.at, center.x, center.y, hit.group, hit.mouth ?? -1)
    }
    #endif
    #if CHARACTER_LAB_REFERENCES
    var destination = stat()
    guard fstat(STDOUT_FILENO, &destination) == 0,
          destination.st_mode & S_IFMT == S_IFIFO else { throw Failure.usage }
    for (hit,vector) in zip(hits,prints) {
        print(hit.at, hit.group, hit.mouth ?? -1, vector.base64EncodedString())
    }
    #endif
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
