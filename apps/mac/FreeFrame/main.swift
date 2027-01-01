// Review for Mac (fork): your FreeFrame server in a native window.
//
// Everything is the server's own pages, so every update you deploy shows up
// here straight away. What the app adds is what a browser can't do:
//   * drag a sound effect out as a real file, so it drops into Avid (or any
//     app) like a file from Finder;
//   * downloads, file uploads, camera/microphone;
//   * Mac notifications for chat (direct messages, @mentions) while it's open.
//
// Build: apps/mac/build.sh (or the "Mac app" GitHub Action), no Xcode project.

import AppKit
import UserNotifications
import UniformTypeIdentifiers
import WebKit

/// The page takes the first click even when the app isn't in front, so a
/// sound can be dragged straight out of a window in the background, as from
/// Finder (fork).
final class ReviewWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

let serverKey = "server"

// MARK: - Sound effects drag

/// A file to hand over on drag: the original on the mounted share, or a copy
/// fetched from the server into the app's cache.
final class DragFiles {
    struct Want { let id: String; let url: URL; let name: String; let local: String? }
    private var ready: [String: URL] = [:]
    private var fetching: Set<String> = []
    private let lock = NSLock()

    static let cache: URL = {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("Review/Sounds", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    static func want(_ body: [String: Any]) -> Want? {
        guard let id = body["id"] as? String, let s = body["url"] as? String, let url = URL(string: s),
              let name = body["name"] as? String else { return nil }
        return Want(id: id, url: url, name: name, local: body["local"] as? String)
    }

    /// The file for this sound if it's to hand right now.
    func file(for w: Want) -> URL? {
        if let p = w.local, FileManager.default.isReadableFile(atPath: p) { return URL(fileURLWithPath: p) }
        lock.lock(); defer { lock.unlock() }
        if let u = ready[w.id], FileManager.default.fileExists(atPath: u.path) { return u }
        return nil
    }

    func prepare(_ w: Want, done: ((URL?) -> Void)? = nil) {
        if let f = file(for: w) { done?(f); return }
        lock.lock()
        if fetching.contains(w.id) { lock.unlock(); return }
        fetching.insert(w.id)
        lock.unlock()
        let dir = DragFiles.cache.appendingPathComponent(UUID().uuidString, isDirectory: true)
        URLSession.shared.downloadTask(with: w.url) { tmp, resp, _ in
            var out: URL?
            if let tmp = tmp, (resp as? HTTPURLResponse)?.statusCode ?? 0 < 400 {
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let dest = dir.appendingPathComponent(w.name)
                if (try? FileManager.default.moveItem(at: tmp, to: dest)) != nil { out = dest }
            }
            self.lock.lock()
            self.fetching.remove(w.id)
            if let out = out { self.ready[w.id] = out }
            self.lock.unlock()
            done?(out)
        }.resume()
    }

    /// Copies not used for a day go.
    static func tidy() {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: cache, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        for u in items {
            let d = (try? u.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if Date().timeIntervalSince(d) > 86400 { try? fm.removeItem(at: u) }
        }
    }
}

/// Writes a sound that wasn't ready yet when the drag started (Finder and
/// most apps accept these "promised" files).
final class PromiseDelegate: NSObject, NSFilePromiseProviderDelegate {
    let want: DragFiles.Want
    let files: DragFiles
    init(_ w: DragFiles.Want, _ f: DragFiles) { want = w; files = f }
    func filePromiseProvider(_ p: NSFilePromiseProvider, fileNameForType fileType: String) -> String { want.name }
    func filePromiseProvider(_ p: NSFilePromiseProvider, writePromiseTo url: URL, completionHandler: @escaping (Error?) -> Void) {
        files.prepare(want) { src in
            guard let src = src else { completionHandler(CocoaError(.fileReadUnknown)); return }
            do {
                try? FileManager.default.removeItem(at: url)
                try FileManager.default.copyItem(at: src, to: url)
                completionHandler(nil)
            } catch { completionHandler(error) }
        }
    }
}

// MARK: - Window

/// Keeps the Mac awake while the page has uploads to send (fork).
///
/// The page says `{kind: "uploads", active}` when that changes, and again
/// every minute while active. While active the app holds a macOS activity
/// assertion (`.userInitiated`: no idle system sleep and no App Nap; the
/// displays still sleep as set in System Settings) and keeps the page
/// scheduled while its window is minimized, hidden, covered or on another
/// desktop (`inactiveSchedulingPolicy`, macOS 14+). Both are let go 30 s after
/// the page says it's done (so the gap between one file and the next is
/// covered), when the page goes away, or when it has said nothing for five
/// minutes. Energy saving is untouched the rest of the time.
final class UploadKeepAwake {
    private var activity: NSObjectProtocol?
    private var releaseTimer: Timer?
    private var watchdog: Timer?
    private var lastHeard = Date.distantPast
    private weak var web: WKWebView?
    private var savedPolicy: Int?
    /// Tell the page (and its diagnostics) what the app is doing.
    var tell: (String) -> Void = { _ in }

    init(web: WKWebView) { self.web = web }

    var holding: Bool { activity != nil }

    func page(active: Bool) {
        lastHeard = Date()
        if active {
            releaseTimer?.invalidate(); releaseTimer = nil
            hold()
        } else if holding && releaseTimer == nil {
            // A short grace: the next queued file starts a moment after one ends.
            releaseTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: false) { [weak self] _ in
                self?.release(why: "done")
            }
        }
    }

    private func hold() {
        guard activity == nil else { return }
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiated],
            reason: "Uploading files to FreeFrame")
        if #available(macOS 14.0, *), let prefs = web?.configuration.preferences {
            savedPolicy = prefs.inactiveSchedulingPolicy.rawValue
            prefs.inactiveSchedulingPolicy = .none
        }
        watchdog = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if Date().timeIntervalSince(self.lastHeard) > 300 { self.release(why: "page-silent") }
        }
        tell("awake-on")
    }

    func release(why: String) {
        releaseTimer?.invalidate(); releaseTimer = nil
        watchdog?.invalidate(); watchdog = nil
        guard let a = activity else { return }
        ProcessInfo.processInfo.endActivity(a)
        activity = nil
        if #available(macOS 14.0, *), let prefs = web?.configuration.preferences, let raw = savedPolicy,
           let p = WKPreferences.InactiveSchedulingPolicy(rawValue: raw) {
            prefs.inactiveSchedulingPolicy = p
        }
        savedPolicy = nil
        tell("awake-off:\(why)")
    }
}

final class WebWindow: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, NSDraggingSource, WKDownloadDelegate {
    let window: NSWindow
    let web: WKWebView
    let files = DragFiles()
    var lastMouse: NSEvent?
    /// The sound pressed on, waiting for the mouse to move.
    var armed: [DragFiles.Want] = []
    /// A picture of the pressed row, and where in it the pointer was (CSS px),
    /// so the drag shows the row as a browser does, not a bare file icon.
    var armedImage: NSImage?
    var armedGrab: NSPoint = .zero
    var armedSize: NSSize = .zero
    var downAt: NSPoint = .zero
    var promise: PromiseDelegate?
    var promiseList: [PromiseDelegate] = []
    var monitor: Any?
    /// The sounds in the drag under way (their ids), for a drop inside the window.
    var dragIds: [String] = []
    /// Keeps the Mac awake while the page has uploads to send (fork).
    var keepAwake: UploadKeepAwake!
    var sleepObservers: [NSObjectProtocol] = []

    init(url: URL) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        let ucc = WKUserContentController()
        config.userContentController = ucc
        web = ReviewWebView(frame: .zero, configuration: config)
        web.allowsBackForwardNavigationGestures = true
        web.customUserAgent = nil
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        super.init()
        ucc.add(self, name: "freeframe")
        // Tells the page this app starts sound drags from the mouse itself (2)
        // and shows Mac notifications (3).
        let ver = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        // The app's version too, so the page can say when a newer build is out.
        // 4: keeps the Mac awake for uploads, and says when it sleeps and wakes.
        ucc.addUserScript(WKUserScript(source: "window.__reviewApp = 4; window.__reviewAppVersion = '\(ver)'",
                                       injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web.navigationDelegate = self
        web.uiDelegate = self
        keepAwake = UploadKeepAwake(web: web)
        keepAwake.tell = { [weak self] e in self?.pageEvent(e) }
        // Sleep and wake, for the page's uploads (fork): it reports a sleeping
        // sender as such, and checks its transfers when the Mac wakes.
        let wsnc = NSWorkspace.shared.notificationCenter
        sleepObservers.append(wsnc.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            self?.pageEvent("sleep")
        })
        sleepObservers.append(wsnc.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.pageEvent("wake")
        })
        window.title = "Review"
        window.contentView = web
        window.setFrameAutosaveName("ReviewMain")
        if window.frame.origin == .zero { window.center() }
        window.makeKeyAndOrderFront(nil)
        // Remember the mouse, so a drag the page asks for can start from it.
        // A drag starts from the mouse itself: pressed on a sound (the page
        // says which), then moved a few points. The page's own drag is held
        // back, so the event goes to ours instead.
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] e in
            guard let self = self else { return e }
            switch e.type {
            case .leftMouseDown:
                self.lastMouse = e
                self.downAt = e.locationInWindow
                self.armed = []
                // Ask the page what's under the mouse right away, rather than
                // waiting for it to say: quicker, and it works on the click
                // that brings the window to the front too.
                if e.window === self.window, let pt = self.cssPoint(e.locationInWindow) {
                    self.web.evaluateJavaScript("window.__ffArmAt && window.__ffArmAt(\(pt.0), \(pt.1))", completionHandler: nil)
                }
            case .leftMouseUp:
                self.armed = []
            default:
                self.lastMouse = e
                if !self.armed.isEmpty, e.window === self.window {
                    let p = e.locationInWindow
                    if hypot(p.x - self.downAt.x, p.y - self.downAt.y) > 4 {
                        let ws = self.armed
                        self.armed = []
                        self.startDrag(ws, event: e)
                        return nil
                    }
                }
            }
            return e
        }
        web.load(URLRequest(url: url))
    }

    /// Tell the page's uploads what the Mac is doing (fork): "sleep", "wake",
    /// "awake-on", "awake-off:<why>". The page records it in its upload
    /// diagnostics and checks its transfers on wake.
    func pageEvent(_ e: String) {
        let parts = e.split(separator: ":", maxSplits: 1).map(String.init)
        let name = parts[0].replacingOccurrences(of: "'", with: "")
        let why = parts.count > 1 ? parts[1].replacingOccurrences(of: "'", with: "") : ""
        web.evaluateJavaScript("window.__ffUploadEvent && window.__ffUploadEvent('\(name)', {why: '\(why)'})", completionHandler: nil)
    }

    // The page posts {kind: "prepare" | "drag", id, url, name, local}.
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
        if kind == "uploads" { keepAwake.page(active: body["active"] as? Bool ?? false); return }
        if kind == "retry" { if let s = AppDelegate.server { web.load(URLRequest(url: s)) }; return }
        if kind == "server" { (NSApp.delegate as? AppDelegate)?.askServer(); return }
        if kind == "notify" {
            AppDelegate.notify(title: body["title"] as? String ?? "Review", body: body["body"] as? String ?? "",
                               path: body["url"] as? String ?? "/")
            return
        }
        guard let w = DragFiles.want(body) else { return }
        if kind == "prepare" { files.prepare(w); return }
        if kind == "arm" {
            // Several sounds picked: each its own file in the one drag.
            var all = [w]
            if let list = body["items"] as? [[String: Any]] {
                let many = list.compactMap { DragFiles.want($0) }
                if !many.isEmpty { all = many }
            }
            // Only while the button is still down (the message can arrive late).
            if NSEvent.pressedMouseButtons & 1 == 1 {
                armed = all
                snapRow(body)
                // The mouse already moved far enough before this arrived (a
                // quick flick): start the drag now, not on the next move.
                if let e = lastMouse, e.type == .leftMouseDragged, e.window === window,
                   hypot(e.locationInWindow.x - downAt.x, e.locationInWindow.y - downAt.y) > 4 {
                    armed = []
                    startDrag(all, event: e)
                }
            }
            all.forEach { files.prepare($0) }
            return
        }
        guard kind == "drag", let event = lastMouse, NSEvent.pressedMouseButtons & 1 == 1 else { return }
        startDrag([w], event: event)
    }

    /// A point in the window as the page's CSS pixels (nil outside the page).
    func cssPoint(_ inWindow: NSPoint) -> (Double, Double)? {
        let p = web.convert(inWindow, from: nil)
        guard web.bounds.contains(p) else { return nil }
        let z = Double(web.pageZoom)
        let y = web.isFlipped ? p.y : web.bounds.height - p.y
        return (Double(p.x) / z, Double(y) / z)
    }

    /// Picture the pressed row for the drag (ready well before the mouse
    /// has moved the few points that start one; if not, the icon is used).
    func snapRow(_ body: [String: Any]) {
        armedImage = nil
        guard let r = body["rect"] as? [String: Any], let at = body["at"] as? [String: Any],
              let x = (r["x"] as? NSNumber)?.doubleValue, let y = (r["y"] as? NSNumber)?.doubleValue,
              let w = (r["w"] as? NSNumber)?.doubleValue, let h = (r["h"] as? NSNumber)?.doubleValue,
              let px = (at["x"] as? NSNumber)?.doubleValue, let py = (at["y"] as? NSNumber)?.doubleValue,
              w > 0, h > 0 else { return }
        let z = Double(web.pageZoom)
        let cfg = WKSnapshotConfiguration()
        cfg.rect = CGRect(x: x * z, y: y * z, width: w * z, height: h * z)
        armedGrab = NSPoint(x: (px - x) * z, y: (py - y) * z)
        armedSize = NSSize(width: w * z, height: h * z)
        web.takeSnapshot(with: cfg) { [weak self] img, _ in
            guard let self, let img, !self.armed.isEmpty else { return }
            // A little see-through, as a browser's drag picture is.
            let faded = NSImage(size: img.size)
            faded.lockFocus()
            img.draw(in: NSRect(origin: .zero, size: img.size), from: .zero, operation: .sourceOver, fraction: 0.8)
            faded.unlockFocus()
            self.armedImage = faded
        }
    }

    func startDrag(_ ws: [DragFiles.Want], event: NSEvent) {
        let at = web.convert(event.locationInWindow, from: nil)
        let icon = NSWorkspace.shared.icon(for: .audio)
        icon.size = NSSize(width: 48, height: 48)
        let rowImage = armedImage
        armedImage = nil
        var promises: [PromiseDelegate] = []
        let items: [NSDraggingItem] = ws.enumerated().map { (i, w) in
            let writer: NSPasteboardWriting
            if let f = files.file(for: w) {
                writer = f as NSURL
            } else {
                let p = PromiseDelegate(w, files)
                promises.append(p)
                writer = NSFilePromiseProvider(fileType: "public.audio", delegate: p)
            }
            let item = NSDraggingItem(pasteboardWriter: writer)
            let o = CGFloat(i) * 6
            if i == 0, let row = rowImage {
                // The row, held where it was grabbed. Over Finder or an Avid
                // bin macOS turns it into the file's icon by itself.
                let top = web.isFlipped ? at.y - armedGrab.y : at.y - (armedSize.height - armedGrab.y)
                item.setDraggingFrame(NSRect(x: at.x - armedGrab.x, y: top, width: armedSize.width, height: armedSize.height),
                                      contents: row)
            } else {
                item.setDraggingFrame(NSRect(x: at.x - 24 + o, y: at.y - 24 - o, width: 48, height: 48), contents: icon)
            }
            return item
        }
        promiseList = promises
        dragIds = ws.map { $0.id }
        web.beginDraggingSession(with: items, event: event, source: self)
    }

    /// Let go inside the window: on Favourites or a collection in the
    /// sidebar, the page puts the sounds there.
    func draggingSession(_ s: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        let ids = dragIds
        dragIds = []
        guard operation == [], !ids.isEmpty, window.frame.contains(screenPoint) else { return }
        let inWindow = window.convertPoint(fromScreen: screenPoint)
        guard let pt = cssPoint(inWindow),
              let json = try? JSONSerialization.data(withJSONObject: ids),
              let list = String(data: json, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__ffDropAt && window.__ffDropAt(\(pt.0), \(pt.1), \(list))", completionHandler: nil)
    }

    func draggingSession(_ s: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? .copy : []
    }

    // The server couldn't be reached: say so, instead of a blank white window.
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { showError(e) }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { showError(e) }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        // The page and its uploads are gone: nothing to keep awake for.
        keepAwake.release(why: "page-ended")
        w.reload()
    }
    // A new page loaded (a reload, or another address): its uploads, if any,
    // say so afresh.
    func webView(_ w: WKWebView, didCommit n: WKNavigation!) { keepAwake.release(why: "page-loaded") }

    func showError(_ e: Error) {
        let ns = e as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }  // a download took over
        let addr = AppDelegate.server?.absoluteString ?? "(none set)"
        let esc = { (s: String) in s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;") }
        let dns = ns.domain == NSURLErrorDomain && [NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed].contains(ns.code)
        let advice = dns
            ? "This Mac could not find the server name. Check your network and the spelling of the address."
            : "If the server is updating, it’ll be back in a minute."
        let tailscale = (AppDelegate.server?.host ?? "").lowercased().hasSuffix(".ts.net")
            ? "<li>This is a Tailscale address: check Tailscale is on and signed in on this Mac.</li>" : ""
        let html = """
        <!doctype html><meta name=color-scheme content="dark light"><style>
        body{font:14px -apple-system;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:#ddd;background:#0a0a0b}
        div{max-width:460px}h1{font-size:18px}code{color:#aaa}li{margin:4px 0;color:#bbb}
        button{font:13px -apple-system;padding:6px 14px;margin-right:8px;border-radius:6px;border:1px solid #444;background:#222;color:#eee}
        </style><div><h1>Can’t reach your Review server</h1>
        <p><code>\(esc(addr))</code><br><span style="color:#888">\(esc(ns.localizedDescription))</span></p>
        <ul><li>\(advice)</li>\(tailscale)
        <li>Check the address opens in Safari.</li></ul>
        <button id="retry">Try again</button>
        <button id="server">Change server…</button>
        <p><span id="status"></span> <button id="pause">Pause retries</button></p></div>
        <script>
        const statusText=document.getElementById('status'), pause=document.getElementById('pause')
        let paused=false, sent=false, seconds=15
        function render(){
          statusText.textContent=paused?'Retries paused':'Retrying in '+seconds+' s'
          pause.textContent=paused?'Resume retries':'Pause retries'
        }
        function send(kind){
          if(sent)return
          sent=true
          clearInterval(timer)
          webkit.messageHandlers.freeframe.postMessage({kind})
        }
        const timer=setInterval(()=>{if(!paused){if(--seconds<=0)send('retry');else render()}},1000)
        window.addEventListener('online',()=>{if(!paused)send('retry')})
        document.getElementById('retry').onclick=()=>send('retry')
        document.getElementById('server').onclick=()=>{
          paused=true
          render()
          webkit.messageHandlers.freeframe.postMessage({kind:'server'})
        }
        pause.onclick=()=>{paused=!paused;seconds=15;render()}
        render()
        </script>
        """
        web.loadHTMLString(html, baseURL: nil)
    }

    // Links to other sites open in the browser; new windows open here.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if a.shouldPerformDownload { decisionHandler(.download); return }
        if let u = a.request.url, let host = u.host, let mine = web.url?.host ?? AppDelegate.server?.host,
           a.navigationType == .linkActivated, host != mine, u.scheme?.hasPrefix("http") == true {
            NSWorkspace.shared.open(u)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(r.canShowMIMEType ? .allow : .download)
    }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url {
            if u.host == web.url?.host { web.load(a.request) } else { NSWorkspace.shared.open(u) }
        }
        return nil
    }

    // <input type="file">: uploads.
    func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = p.allowsMultipleSelection
        panel.canChooseDirectories = p.allowsDirectories
        panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
    }

    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK")
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
    }

    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText d: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = p
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24)); field.stringValue = d ?? ""
        a.accessoryView = field; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    // Calls and voice notes: the Mac asks once, as for any app.
    @available(macOS 12.0, *)
    func webView(_ w: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.grant)
    }

    // Downloads go to Downloads, like Safari.
    func webView(_ w: WKWebView, navigationAction a: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ w: WKWebView, navigationResponse r: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        var dest = dir.appendingPathComponent(name)
        let stem = dest.deletingPathExtension().lastPathComponent, ext = dest.pathExtension
        var n = 2
        while FileManager.default.fileExists(atPath: dest.path) {
            dest = dir.appendingPathComponent(ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)"); n += 1
        }
        completionHandler(dest)
    }
    func downloadDidFinish(_ d: WKDownload) { NSSound(named: "Glass")?.play() }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    static var server: URL? {
        get { UserDefaults.standard.string(forKey: serverKey).flatMap(URL.init(string:)) }
        set { UserDefaults.standard.set(newValue?.absoluteString, forKey: serverKey) }
    }
    var main: WebWindow?

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        DragFiles.tidy()
        let nc = UNUserNotificationCenter.current()
        nc.delegate = self
        nc.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        if AppDelegate.server == nil { askServer() }
        if let s = AppDelegate.server { main = WebWindow(url: s) } else { NSApp.terminate(nil) }
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }

    /// A Mac notification asked for by the page (a chat message for you).
    static func notify(title: String, body: String, path: String) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        c.userInfo = ["path": path]
        c.threadIdentifier = path
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
    }

    // Shown even while the app is in front: the page only asks when it isn't looked at.
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound])
    }

    // Clicked: open the message.
    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        if let path = r.notification.request.content.userInfo["path"] as? String, let s = AppDelegate.server,
           let u = URL(string: path, relativeTo: s) {
            main?.web.load(URLRequest(url: u.absoluteURL))
        }
        main?.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        done()
    }

    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows v: Bool) -> Bool {
        if !v { main?.window.makeKeyAndOrderFront(nil) }
        return true
    }

    @objc func askServer() {
        let a = NSAlert()
        a.messageText = "Your Review server address"
        a.informativeText = "The address you open it at in your browser, e.g. https://frame.example.com"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 340, height: 24))
        field.stringValue = AppDelegate.server?.absoluteString ?? "https://"
        a.accessoryView = field
        a.addButton(withTitle: "Open"); a.addButton(withTitle: "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        var s = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.contains("://") { s = "https://" + s }
        guard let u = URL(string: s), u.host != nil else { return }
        AppDelegate.server = u
        if let m = main { m.web.load(URLRequest(url: u)) }
    }

    @objc func goHome() { if let s = AppDelegate.server { main?.web.load(URLRequest(url: s)) } }
    @objc func goSounds() { if let s = AppDelegate.server { main?.web.load(URLRequest(url: s.appendingPathComponent("sfx"))) } }
    @objc func reload() { main?.web.reload() }
    @objc func back() { main?.web.goBack() }
    @objc func forward() { main?.web.goForward() }
    @objc func showWindow() { main?.window.makeKeyAndOrderFront(nil) }
    @objc func zoomIn() { main.map { $0.web.pageZoom += 0.1 } }
    @objc func zoomOut() { main.map { $0.web.pageZoom = max(0.5, $0.web.pageZoom - 0.1) } }
    @objc func zoomReset() { main?.web.pageZoom = 1 }
    /// ⌘A: in a text field, its text; anywhere else the page's own ⌘A
    /// (select every file in the list), not the whole page's text.
    @objc func selectAllSmart() {
        guard let web = main?.web else { return }
        let js = """
        (function(){var a=document.activeElement;
        if(a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA'||a.isContentEditable))return 'field';
        var e=new KeyboardEvent('keydown',{key:'a',code:'KeyA',metaKey:true,bubbles:true,cancelable:true});
        (a||document.body).dispatchEvent(e);return 'page'})()
        """
        web.evaluateJavaScript(js) { result, _ in
            if (result as? String) == "field" { NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: nil) }
        }
    }

    @objc func copyAddress() {
        guard let u = main?.web.url else { return }
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(u.absoluteString, forType: .string)
    }
    @objc func openInBrowser() { if let u = main?.web.url { NSWorkspace.shared.open(u) } }
    /// Help › Copy Upload Diagnostics (fork): the page's upload timeline, for
    /// a report. No addresses or credentials are in it.
    @objc func copyUploadDiagnostics() {
        main?.web.evaluateJavaScript("window.__ffUploadDiagnostics ? window.__ffUploadDiagnostics() : ''") { result, _ in
            let text = (result as? String) ?? ""
            let awake = (self.main?.keepAwake.holding ?? false) ? "keeping the Mac awake for uploads: yes" : "keeping the Mac awake for uploads: no"
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("\(text)\n\nReview for Mac: \(awake)\n", forType: .string)
        }
    }

    func buildMenu() {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let top = NSMenuItem(); let m = NSMenu(title: title)
            items.forEach(m.addItem); top.submenu = m; bar.addItem(top)
        }
        // `app`: send to NSApp; `responder`: to whatever has focus; else this delegate.
        func item(_ t: String, _ a: Selector?, _ k: String = "", _ mods: NSEvent.ModifierFlags = [.command], app: Bool = false, responder: Bool = false) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = mods
            i.target = responder ? nil : (app ? NSApp : self); return i
        }
        menu("Review", [
            item("About Review", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), app: true),
            .separator(),
            item("Server Address…", #selector(askServer), ","),
            .separator(),
            item("Hide Review", #selector(NSApplication.hide(_:)), "h", app: true),
            item("Quit Review", #selector(NSApplication.terminate(_:)), "q", app: true),
        ])
        // Standard editing keys go to the page (copy/paste/undo in text fields).
        menu("Edit", [
            NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"),
            { let i = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "z"); i.keyEquivalentModifierMask = [.command, .shift]; return i }(),
            .separator(),
            NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"),
            NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"),
            NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"),
            item("Select All", #selector(selectAllSmart), "a"),
        ])
        menu("View", [
            item("Reload", #selector(reload), "r"),
            .separator(),
            item("Actual Size", #selector(zoomReset), "0"),
            item("Zoom In", #selector(zoomIn), "+"),
            item("Zoom Out", #selector(zoomOut), "-"),
            .separator(),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control], responder: true),
        ])
        menu("Go", [
            item("Back", #selector(back), "["),
            item("Forward", #selector(forward), "]"),
            .separator(),
            item("Home", #selector(goHome), "h", [.command, .shift]),
            item("Sound Effects", #selector(goSounds), "e", [.command, .shift]),
            .separator(),
            item("Copy Page Address", #selector(copyAddress), "c", [.command, .shift]),
            item("Open in Browser", #selector(openInBrowser), "o", [.command, .shift]),
        ])
        menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m", responder: true),
            item("Zoom", #selector(NSWindow.performZoom(_:)), "", responder: true),
            .separator(),
            item("Review", #selector(showWindow), "1"),
        ])
        menu("Help", [
            item("Copy Upload Diagnostics", #selector(copyUploadDiagnostics)),
        ])
        NSApp.mainMenu = bar
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
