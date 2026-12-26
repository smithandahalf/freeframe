// Sound against picture, measured from outside: test clips played in the WebKit
// this Mac has (Review's and Safari's), the screen and the sound recorded on
// one clock. Records only while its own window plays test clips; keeps nothing.
import AppKit
import AVFoundation
import ScreenCaptureKit
import WebKit

struct Take { let name, src, opts: String; let rate: Double }
let R: [(String, Double)] = [("24", 24), ("23976", 24000.0 / 1001), ("25", 25), ("2997", 30000.0 / 1001), ("5994", 60000.0 / 1001)]
func live(_ k: String, _ w: String) -> String { "aud/\(k)-\(w)/master.m3u8" }
// 23.976, 29.97 and 59.94 slide against a 60 Hz screen, so a long take of one reads true; 24 and 25 are played three times.
var plan: [Take] = [Take(name: "reference, uncompressed sound", src: "ref23976.mov", opts: "{own:1,until:22}", rate: 24000.0 / 1001)]
for (k, r) in R { for w in ["now", "edit"] {
  if k == "24" || k == "25" { for i in 1...3 { plan.append(Take(name: "\(k)-\(w) played \(i)", src: live(k, w), opts: "{until:7}", rate: r)) } }
  else { plan.append(Take(name: "\(k)-\(w) played", src: live(k, w), opts: "{until:22}", rate: r)) }
  plan.append(Take(name: "\(k)-\(w) 20 switches", src: live(k, w), opts: "{mode:'next',n:20,gap:900,until:21}", rate: r)) } }
let F = 24000.0 / 1001
for w in ["now", "edit"] {
  plan.append(Take(name: "23976-\(w) 20 switches at once", src: live("23976", w), opts: "{mode:'current',n:20,gap:900,until:21}", rate: F))
  plan.append(Take(name: "23976-\(w) adaptive switches", src: live("23976", w), opts: "{mode:'load',n:15,gap:900,until:20}", rate: F))
  plan.append(Take(name: "23976-\(w) sought", src: live("23976", w), opts: "{mode:'seek',n:10,gap:2200,until:1}", rate: F))
  plan.append(Take(name: "23976-\(w) looped", src: live("23976", w), opts: "{mode:'loop',n:5,until:1}", rate: F))
  plan.append(Take(name: "23976-\(w) WebKit's own player", src: live("23976", w), opts: "{own:1,until:22}", rate: F)) }
for i in 1...3 { for w in ["now", "fixed"] { plan.append(Take(name: "24 download \(w) \(i)", src: "dl-\(w).mp4", opts: "{own:1,until:7}", rate: 24)) } }
if CommandLine.arguments.contains("--short") { plan = Array(plan.prefix(3)) }

final class Lab: NSObject, NSApplicationDelegate, WKScriptMessageHandler, SCStreamOutput, SCStreamDelegate {
  var win: NSWindow!, web: WKWebView!, stream: SCStream!
  let q = DispatchQueue(label: "rec")
  var on = false, clicks: [Double] = [], frames: [(Double, Int)] = [], loud: Float = 0, lastClick = -9.0, lastN = -1, shots = 0, lines: [String] = [], at = 0, base: Double? = nil

  func applicationDidFinishLaunching(_: Notification) {
    let c = WKWebViewConfiguration(); c.mediaTypesRequiringUserActionForPlayback = []; c.userContentController.add(self, name: "lab")
    win = NSWindow(contentRect: NSRect(x: 80, y: 300, width: 768, height: 128), styleMask: [.titled], backing: .buffered, defer: false)
    win.title = "Sound test: please leave this window visible"; win.level = .floating
    web = WKWebView(frame: win.contentView!.bounds, configuration: c); win.contentView!.addSubview(web)
    win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    Task { @MainActor in
      do { try await self.record() } catch {
        print("STOPPED: this Mac didn't allow the recording (\(error.localizedDescription)).\nTurn on Terminal in System Settings > Privacy & Security > Screen & System Audio Recording, quit and reopen Terminal, and run the same line again.")
        exit(1) }
      self.web.load(URLRequest(url: URL(string: "http://127.0.0.1:8765/page.html")!)) }
  }
  @MainActor func record() async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let id = (win.screen!.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as! NSNumber).uint32Value
    guard let d = content.displays.first(where: { $0.displayID == id }) else { throw NSError(domain: "lab", code: 1, userInfo: [NSLocalizedDescriptionKey: "no display"]) }
    // Only the strip the clip is in, of this window alone.
    let mine = content.windows.filter { $0.windowID == CGWindowID(win.windowNumber) }
    let f = mine.isEmpty ? SCContentFilter(display: d, excludingWindows: []) : SCContentFilter(display: d, including: mine)
    let s = SCStreamConfiguration(); let r = win.convertToScreen(web.convert(web.bounds, to: nil)); let sc = win.screen!.frame
    s.sourceRect = CGRect(x: r.minX - sc.minX, y: sc.maxY - r.maxY, width: r.width, height: r.height)
    s.width = 384; s.height = 64; s.pixelFormat = kCVPixelFormatType_32BGRA; s.minimumFrameInterval = CMTime(value: 1, timescale: 120); s.queueDepth = 8; s.showsCursor = false
    s.capturesAudio = true; s.sampleRate = 48000; s.channelCount = 1; s.excludesCurrentProcessAudio = false
    // Its own window's sound comes from WebKit's processes: a filter by window can miss it, so sound is taken from the display.
    stream = SCStream(filter: f, configuration: s, delegate: self)
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: q)
    if mine.isEmpty { try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: q) } else {
      let a = SCStreamConfiguration(); a.width = 16; a.height = 16; a.capturesAudio = true; a.sampleRate = 48000; a.channelCount = 1; a.excludesCurrentProcessAudio = false
      ears = SCStream(filter: SCContentFilter(display: d, excludingWindows: []), configuration: a, delegate: self)
      try ears!.addStreamOutput(self, type: .audio, sampleHandlerQueue: q); try await ears!.startCapture() }
    try await stream.startCapture()
  }
  var ears: SCStream?
  func stream(_: SCStream, didStopWithError e: Error) { print("STOPPED: \(e.localizedDescription)"); exit(1) }

  func stream(_: SCStream, didOutputSampleBuffer b: CMSampleBuffer, of type: SCStreamOutputType) {
    guard on else { return }
    let t = CMSampleBufferGetPresentationTimeStamp(b).seconds
    if type == .audio {
      try? b.withAudioBufferList { l, _ in
        guard let p = l.first, let d = p.mData else { return }
        let n = Int(p.mDataByteSize) / 4, x = d.assumingMemoryBound(to: Float.self)
        for i in 0..<n { let a = abs(x[i]); loud = max(loud, a); if a > 0.15 { let u = t + Double(i) / 48000; if u - lastClick > 0.06 { clicks.append(u) }; lastClick = u } } }
    } else if type == .screen, let px = CMSampleBufferGetImageBuffer(b) {
      let info = (CMSampleBufferGetSampleAttachmentsArray(b, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
      var when = t; if let h = info?[.displayTime] as? UInt64 { when = CMClockMakeHostTimeFromSystemUnits(h).seconds }
      CVPixelBufferLockBaseAddress(px, .readOnly); defer { CVPixelBufferUnlockBaseAddress(px, .readOnly) }
      let w = CVPixelBufferGetWidth(px), h = CVPixelBufferGetHeight(px), row = CVPixelBufferGetBytesPerRow(px), m = CVPixelBufferGetBaseAddress(px)!.assumingMemoryBound(to: UInt8.self)
      var n = 0; for k in 0..<12 where m[(h / 2) * row + (k * w / 12 + w / 24) * 4 + 1] > 128 { n |= 1 << k }
      shots += 1; if n != lastN { frames.append((when, n)); lastN = n } }
  }

  func userContentController(_: WKUserContentController, didReceive m: WKScriptMessage) {
    let p = (m.body as! String).split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
    switch p[0] {
    case "ready": next()
    case "go": q.async { self.clicks = []; self.frames = []; self.loud = 0; self.lastN = -1; self.lastClick = -9; self.shots = 0; self.on = true }
    case "done": q.asyncAfter(deadline: .now() + 0.3) { self.on = false; self.tell(p.count > 1 ? p[1] : ""); DispatchQueue.main.async { self.at += 1; self.next() } }
    default: break }
  }
  func next() {
    guard at < plan.count else { print("DONE"); exit(0) }
    let t = plan[at]; web.evaluateJavaScript("take(\(at),'\(t.src)',\(t.opts));0")
  }
  func tell(_ err: String) {
    let t = plan[at], step = Int(t.rate.rounded()) / 2, med = { (a: [Double]) -> Double in a.sorted()[a.count / 2] }
    // The picture's clock round each click, from every frame that came up near it, against the click's own frame.
    var e: [(Double, Double)] = []
    for c in clicks {
      let near = frames.filter { abs($0.0 - c) < 0.9 && $0.1 > 0 }.map { ($0.0 - Double($0.1) / t.rate) }
      guard near.count > 8 else { continue }
      let m = med(near), same = near.filter { abs($0 - m) < 0.03 }  // (not the other side of a jump)
      guard same.count > 8 else { continue }
      let clock = same.reduce(0, +) / Double(same.count), at = (c - clock) * t.rate / Double(step), k = at.rounded()
      if k >= 1 { e.append((c, (at - k) * Double(step) / t.rate * 1000)) } }
    let f = { (x: Double) in String(format: "%.1f", x) }
    guard e.count > 3 else { print("\(t.name): not measured (\(clicks.count) clicks, loudest \(loud), \(frames.count) pictures in \(shots) captures) \(err)"); return }
    let v = e.map { $0.1 }; let first = med(Array(v.prefix(5))), last = med(Array(v.suffix(5))), all = med(v)
    if at == 0 { base = all }
    let z = base ?? 0
    print("\(t.name): sound \(f(first - z)) at first, \(f(last - z)) at the end, middle \(f(all - z)); \(f(v.min()! - z)) to \(f(v.max()! - z)); \(e.count) of \(clicks.count) clicks\(at == 0 ? " (zero is here; as recorded \(f(all)))" : "") \(err)")
    fflush(stdout)
  }
}
setbuf(stdout, nil)
print("macOS \(ProcessInfo.processInfo.operatingSystemVersionString). Milliseconds, sound after its picture. \"now\": streams as they are; \"edit\" and \"fixed\": corrected.")
let app = NSApplication.shared; let lab = Lab(); app.setActivationPolicy(.regular); app.delegate = lab; app.run()
