// What Apple's own framework reads: where the clicks fall against the picture's clock.
import AVFoundation
for f in CommandLine.arguments.dropFirst() {
  let a = AVURLAsset(url: URL(fileURLWithPath: f), options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
  func read(_ t: AVMediaType, _ s: [String: Any]?) -> AVAssetReaderTrackOutput? {
    guard let k = a.tracks(withMediaType: t).first else { return nil }
    return AVAssetReaderTrackOutput(track: k, outputSettings: s) }
  guard let r = try? AVAssetReader(asset: a), let o = read(.audio, [AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false, AVLinearPCMIsBigEndianKey: false]), let v = read(.video, nil) else { print("SOUND apple", f, "no tracks"); continue }
  r.add(o); r.add(v); r.startReading(); var c: [Double] = []; var last = -9.0; var end = 0.0; var first: Double? = nil
  while let b = o.copyNextSampleBuffer() { let t = CMSampleBufferGetPresentationTimeStamp(b).seconds; if first == nil { first = t }; guard let d = CMSampleBufferGetDataBuffer(b) else { continue }
    var n = 0; var p: UnsafeMutablePointer<Int8>? = nil; CMBlockBufferGetDataPointer(d, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &n, dataPointerOut: &p); let q = UnsafeRawPointer(p!).bindMemory(to: Float.self, capacity: n / 4)
    for i in 0..<(n / 4) where abs(q[i]) > 0.2 { let x = t + Double(i) / 48000; if x - last > 0.06 { c.append(x) }; last = x; end = x } }
  let pv = v.copyNextSampleBuffer().map { CMSampleBufferGetPresentationTimeStamp($0).seconds } ?? -1
  print("SOUND apple", f, "sound from", first ?? -1, "clicks", c.prefix(4).map { String(format: "%.4f", $0) }, "last sound", String(format: "%.4f", end), "first picture", pv, "length", a.duration.seconds) }
