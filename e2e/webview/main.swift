import Cocoa
import WebKit
let token = CommandLine.arguments[1], script = try! String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8), label = CommandLine.arguments[3]
struct Trial { let name: String; let wait: Int; let play: Bool; let f: Int; let k: Int }
var trials: [Trial] = []
for d in ["delay=150", "delay=400", "delay=1000", "trickle=500"] {
  for (n, w, p) in [("paused+450", 450, false), ("paused+0", 0, false), ("played450", 450, true)] {
    for k in 0..<10 { trials.append(Trial(name: "\(label) \(d) \(n)", wait: w, play: p, f: [60, 60, 60, 95, 144][k % 5], k: k)) }
  }
}
class H: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) { print(m.body); fflush(stdout); if m.webView === web { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { next() } } }
  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    let b = m.body as! [String: Double], c = WKSnapshotConfiguration()
    // The picture inside the element, letterboxed.
    let s = min(b["w"]! / b["vw"]!, b["h"]! / b["vh"]!), w = b["vw"]! * s, h = b["vh"]! * s
    c.rect = CGRect(x: b["x"]! + (b["w"]! - w) / 2, y: b["y"]! + (b["h"]! - h) / 2, width: w, height: h)
    c.afterScreenUpdates = false
    web.takeSnapshot(with: c) { i, e in
      guard let t = i?.tiffRepresentation, let r = NSBitmapImageRep(data: t) else { return replyHandler(-1, nil) }
      var n = 0
      for k in 0..<12 { if let p = r.colorAt(x: Int((Double(k) + 0.5) * Double(r.pixelsWide) / 12), y: r.pixelsHigh / 2)?.usingColorSpace(.deviceRGB), p.redComponent > 0.5 { n |= 1 << k } }
      replyHandler(n, nil)
    }
  }
  func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { print("LOAD FAILED", e); exit(1) }
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) { print("PAGE GONE"); next() }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let h = H()
let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
win.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
var web: WKWebView! = nil
var i = -1
func next() {
  i += 1
  web?.removeFromSuperview()
  if i >= trials.count { print("DONE"); exit(0) }
  let t = trials[i], c = WKWebViewConfiguration()
  c.websiteDataStore = .nonPersistent()
  c.mediaTypesRequiringUserActionForPlayback = []
  c.userContentController.add(h, name: "log")
  c.userContentController.addScriptMessageHandler(h, contentWorld: .page, name: "snap")
  let o = "window.__probe={token:'\(token)',name:'\(t.name)',wait:\(t.wait),play:\(t.play),want:\(t.f),k:\(t.k),t:\((Double(t.f) + 0.5) * 1001 / 24000)};"
  c.userContentController.addUserScript(WKUserScript(source: o + script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  _ = try? String(contentsOf: URL(string: "http://localhost:8000/__set?\(t.name.split(separator: " ")[1])")!, encoding: .utf8)
  web = WKWebView(frame: win.contentView!.bounds, configuration: c)
  web.navigationDelegate = h
  win.contentView!.addSubview(web)
  web.load(URLRequest(url: URL(string: "http://localhost:3000/projects/p-northern-lights/assets/a-nl104-dircut/vfx")!))
  let mine = i
  DispatchQueue.main.asyncAfter(deadline: .now() + 60) { if i == mine { print("TRIAL \(t.name) took too long"); fflush(stdout); next() } }
}
next()
app.run()
