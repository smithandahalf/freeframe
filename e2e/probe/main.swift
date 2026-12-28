import Cocoa
import WebKit
class H: NSObject, WKScriptMessageHandler {
  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
    print(m.body); fflush(stdout)
    if "\(m.body)" == "DONE" { exit(0) }
  }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let conf = WKWebViewConfiguration()
let h = H()
conf.userContentController.add(h, name: "log")
conf.mediaTypesRequiringUserActionForPlayback = []
conf.websiteDataStore = .nonPersistent()
let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 500), styleMask: [.titled], backing: .buffered, defer: false)
let web = WKWebView(frame: win.contentView!.bounds, configuration: conf)
win.contentView!.addSubview(web)
win.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
DispatchQueue.main.asyncAfter(deadline: .now() + 2400) { print("TIMEOUT"); exit(1) }
app.run()
