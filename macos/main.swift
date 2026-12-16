// Screaming Dog – native macOS-Hülle.
//
// Startet den Node-Server aus Contents/Resources/app als Kindprozess und zeigt die Oberfläche
// in einem WKWebView. Kein Electron, kein Xcode-Projekt: gebaut von scripts/build-mac-app.sh.
//
// Prozess-Vertrag mit dem Server:
//   <node> app/server/index.ts  mit NODE_ENV=production, PORT=47610, SD_DATA_DIR, SD_PARENT_WATCH=1.
//   stdin ist eine Pipe, die nur diese App offen hält – stirbt die App, sieht der Server EOF und
//   beendet sich. Beim Beenden: SIGTERM, kurz warten, notfalls SIGKILL.
//
// Debug-Haken (zum Prüfen ohne Bildschirmaufnahme):
//   SD_SNAPSHOT_PATH   PNG der Seite nach dem Laden dorthin schreiben
//   SD_SNAPSHOT_DELAY  Wartezeit vor dem Snapshot in Sekunden (Standard 3)
//   SD_SNAPSHOT_QUIT   „1“: nach dem Snapshot beenden
//   SD_EVAL_JS         Funktionsrumpf, der vorher in der Seite läuft (await erlaubt, Ergebnis per
//                      `return`); das Ergebnis landet in <SD_SNAPSHOT_PATH>.txt
//   SD_DOWNLOAD_DIR    Downloads ohne Sicherungsdialog in diesen Ordner schreiben
//   SD_NODE            Pfad zu node (sonst node-path aus dem Bundle, Homebrew, Login-Shell)
//   SD_PORT            anderer Server-Port  ┐ zusammen: eine zweite, völlig getrennte Instanz
//   SD_APP_DATA_DIR    anderer Datenordner  ┘ zum Testen, ohne die laufende App zu berühren

import AppKit
import WebKit

let appName = "Screaming Dog"
let env = ProcessInfo.processInfo.environment
let serverPort = Int(env["SD_PORT"] ?? "") ?? 47610
let serverOrigin = URL(string: "http://127.0.0.1:\(serverPort)/")!

// MARK: - Theme

enum Theme: String {
    case light, dark

    /// `--surface` aus web/src/styles/index.css – die Fläche der Kopfzeile, in die die Titelleiste übergeht.
    var surface: NSColor {
        switch self {
        case .light: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
        case .dark: NSColor(srgbRed: 0x19 / 255, green: 0x18 / 255, blue: 0x17 / 255, alpha: 1)
        }
    }

    var appearance: NSAppearance? { NSAppearance(named: self == .dark ? .darkAqua : .aqua) }

    /// Zuletzt von der Seite gemeldetes Theme, sonst das des Systems.
    @MainActor static var initial: Theme {
        if let saved = UserDefaults.standard.string(forKey: "theme"), let theme = Theme(rawValue: saved) {
            return theme
        }
        return NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? .dark : .light
    }
}

// MARK: - Server

@MainActor
final class ServerController {
    let dataDir = env["SD_APP_DATA_DIR"].map { URL(fileURLWithPath: $0, isDirectory: true) }
        ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(appName, isDirectory: true)
    var logFile: URL { dataDir.appendingPathComponent("server.log") }

    private let appDir = Bundle.main.resourceURL!.appendingPathComponent("app", isDirectory: true)
    private let session = URLSession(configuration: .ephemeral)
    private var process: Process?
    private var stdinPipe: Pipe?
    private var stopping = false

    /// Wird aufgerufen, wenn der eigene Server von selbst endet (nicht beim Beenden der App).
    var onUnexpectedExit: (() -> Void)?

    var isRunning: Bool { process?.isRunning ?? false }

    /// Antwortet auf dem Port ein Screaming-Dog-Server?
    func probe() async -> Bool {
        var request = URLRequest(url: URL(string: "api/sync?since=0&crawl=", relativeTo: serverOrigin)!)
        request.timeoutInterval = 1
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return json["status"] != nil && json["version"] != nil
    }

    /// SD_NODE → node-path aus dem Bundle → Homebrew → /usr/local → Login-Shell.
    func findNode() -> URL? {
        let fm = FileManager.default
        var candidates: [String] = []
        if let path = env["SD_NODE"] { candidates.append(path) }
        if let url = Bundle.main.url(forResource: "node-path", withExtension: nil),
           let path = try? String(contentsOf: url, encoding: .utf8) {
            candidates.append(path.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        candidates += ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
        if let path = candidates.first(where: { !$0.isEmpty && fm.isExecutableFile(atPath: $0) }) {
            return URL(fileURLWithPath: path)
        }
        if let path = Self.nodeFromLoginShell(), fm.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return nil
    }

    /// Letzter Ausweg (z. B. nvm, fnm): die Login-Shell fragen, höchstens 5 Sekunden.
    private static func nodeFromLoginShell() -> String? {
        let shell = Process()
        shell.executableURL = URL(fileURLWithPath: "/bin/zsh")
        shell.arguments = ["-lc", "command -v node"]
        let out = Pipe()
        shell.standardOutput = out
        shell.standardError = FileHandle.nullDevice
        shell.standardInput = FileHandle.nullDevice
        guard (try? shell.run()) != nil else { return nil }
        let deadline = Date().addingTimeInterval(5)
        while shell.isRunning && Date() < deadline { usleep(20_000) }
        if shell.isRunning { shell.terminate(); return nil }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        let path = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return path.hasPrefix("/") ? path : nil
    }

    func launch(node: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: dataDir, withIntermediateDirectories: true)
        let header = "# \(Date().formatted(date: .numeric, time: .standard)) · \(node.path)\n"
        fm.createFile(atPath: logFile.path, contents: Data(header.utf8))
        let log = try FileHandle(forWritingTo: logFile)
        log.seekToEndOfFile()

        let process = Process()
        process.executableURL = node
        process.arguments = [appDir.appendingPathComponent("server/index.ts").path]
        process.currentDirectoryURL = appDir
        var environment = env
        environment["NODE_ENV"] = "production"
        environment["PORT"] = String(serverPort)
        environment["SD_DATA_DIR"] = dataDir.path
        environment["SD_PARENT_WATCH"] = "1"
        process.environment = environment
        let pipe = Pipe() // Schreibende bleibt hier offen; Process gibt dem Kind nur 0, 1 und 2 mit.
        process.standardInput = pipe
        process.standardOutput = log
        process.standardError = log
        process.qualityOfService = .userInitiated
        process.terminationHandler = { _ in
            Task { @MainActor [weak self] in self?.processDidExit() }
        }
        try process.run()
        self.process = process
        self.stdinPipe = pipe
    }

    private func processDidExit() {
        stdinPipe = nil
        if !stopping { onUnexpectedExit?() }
    }

    /// SIGTERM, bis zu 5 s warten (der Server sichert einen laufenden Crawl), dann SIGKILL.
    /// Bewusst blockierend: läuft nur beim Beenden, und ein Warten über Tasks hinge fest, wenn
    /// terminate(_:) selbst aus einem Main-Actor-Task kommt (verschachtelte Run-Loop).
    func stop() {
        guard let process, process.isRunning else { return }
        stopping = true
        process.terminate()
        let deadline = Date().addingTimeInterval(5)
        while process.isRunning && Date() < deadline { usleep(20_000) }
        if process.isRunning {
            kill(process.processIdentifier, SIGKILL)
            while process.isRunning { usleep(10_000) }
        }
    }

    /// Letzte Zeilen aus server.log für Fehlermeldungen.
    func logTail(lines: Int = 20) -> String {
        guard let data = try? Data(contentsOf: logFile) else { return "" }
        let all = String(decoding: data, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: true)
        return all.suffix(lines).joined(separator: "\n")
    }
}

// MARK: - App

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
    WKScriptMessageHandler, WKDownloadDelegate {
    private let server = ServerController()
    private var window: NSWindow!
    private var webView: WKWebView!
    private var activity: NSObjectProtocol?
    private var signalSources: [DispatchSourceSignal] = []
    private var revealed = false
    private var serverReady = false
    private var quitting = false

    // MARK: Start

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
        activity = ProcessInfo.processInfo.beginActivity(
            options: .userInitiatedAllowingIdleSystemSleep, reason: "Crawls laufen auch im Hintergrund")
        NSApp.mainMenu = buildMenu()
        buildWindow()
        handleTerminationSignals()
        activate()

        server.onUnexpectedExit = { [weak self] in self?.serverCrashed() }
        Task { await boot() }
    }

    private func boot() async {
        if await server.probe() { // z. B. eine zweite Instanz: den laufenden Server mitbenutzen
            webView.load(URLRequest(url: serverOrigin))
            return
        }
        serverReady = false
        guard let node = server.findNode() else {
            fail("Node.js wurde nicht gefunden.",
                 "Screaming Dog braucht Node.js (Version 24 oder neuer). Installiere es z. B. mit „brew install node“ und starte die App danach erneut.")
            return
        }
        do {
            try server.launch(node: node)
        } catch {
            fail("Der Server konnte nicht gestartet werden.", error.localizedDescription)
            return
        }
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline && server.isRunning {
            if await server.probe() {
                serverReady = true
                webView.load(URLRequest(url: serverOrigin))
                return
            }
            try? await Task.sleep(for: .milliseconds(100))
        }
        fail("Der Server ist nicht gestartet.",
             "Node: \(node.path)\nProtokoll: \(server.logFile.path)", log: server.logTail())
    }

    private func fail(_ message: String, _ info: String, log: String = "") {
        guard !quitting else { return }
        showAlert(message, info, log: log, buttons: ["Beenden"])
        NSApp.terminate(nil)
    }

    private func serverCrashed() {
        guard serverReady, !quitting else { return } // während des Starts meldet boot() den Fehler
        serverReady = false
        let answer = showAlert("Der Server wurde unerwartet beendet.",
                               "Protokoll: \(server.logFile.path)", log: server.logTail(),
                               buttons: ["Neu starten", "Beenden"])
        if answer == .alertFirstButtonReturn {
            Task { await boot() }
        } else {
            NSApp.terminate(nil)
        }
    }

    @discardableResult
    private func showAlert(_ message: String, _ info: String, log: String, buttons: [String]) -> NSApplication.ModalResponse {
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = message
        alert.informativeText = info
        buttons.forEach { alert.addButton(withTitle: $0) }
        if !log.isEmpty {
            let scroll = NSTextView.scrollableTextView()
            scroll.frame = NSRect(x: 0, y: 0, width: 560, height: 180)
            scroll.borderType = .bezelBorder
            let text = scroll.documentView as! NSTextView
            text.isEditable = false
            text.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
            text.string = log
            text.scrollToEndOfDocument(nil)
            alert.accessoryView = scroll
        }
        activate()
        return alert.runModal()
    }

    private func activate() {
        if #available(macOS 14, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
    }

    // MARK: Fenster und WebView

    private func buildWindow() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true // landet ohnehin im Browser
        config.userContentController.add(self, name: "screamingDog")

        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1440, height: 900), configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = false
        webView.pageZoom = UserDefaults.standard.object(forKey: "pageZoom") as? CGFloat ?? 1
        webView.alphaValue = 0 // bis zum ersten Laden nur die ruhige Fensterfläche zeigen
        if #available(macOS 13.3, *) { webView.isInspectable = true }
        // Nur für Snapshots: auch bei verdecktem Fenster oder schlafendem Bildschirm normal rendern,
        // sonst friert WebKit Übergänge, rAF und ResizeObserver ein (private WebKit-Einstellung).
        if env["SD_SNAPSHOT_PATH"] != nil, webView.responds(to: Selector(("_setWindowOcclusionDetectionEnabled:"))) {
            webView.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        }

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = appName
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.contentMinSize = NSSize(width: 1040, height: 660)
        window.contentView = webView
        window.isReleasedWhenClosed = false
        apply(Theme.initial)
        window.center()
        window.setFrameAutosaveName("Hauptfenster")
        window.makeKeyAndOrderFront(nil)
    }

    private func apply(_ theme: Theme) {
        window.appearance = theme.appearance
        window.backgroundColor = theme.surface
        webView.underPageBackgroundColor = theme.surface
        UserDefaults.standard.set(theme.rawValue, forKey: "theme")
    }

    private func reveal() {
        guard !revealed else { return }
        revealed = true
        Task {
            try? await Task.sleep(for: .milliseconds(80)) // erstem Frame Zeit geben
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.15
                webView.animator().alphaValue = 1
            }, completionHandler: nil)
            await runSnapshotHook()
        }
    }

    // MARK: Navigation

    private func isInternal(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port == serverPort
    }

    private func openExternally(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else {
            NSLog("Externer Link ignoriert: %@", url.absoluteString)
            return
        }
        NSLog("Öffne im Standardbrowser: %@", url.absoluteString)
        NSWorkspace.shared.open(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        guard let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        if isInternal(url) || ["about", "blob", "data"].contains(url.scheme ?? "") {
            decisionHandler(.allow)
            return
        }
        // Fremde Adresse: Hauptframe oder neues Fenster (target=_blank) → Standardbrowser.
        if action.targetFrame?.isMainFrame ?? true { openExternally(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
        if disposition?.lowercased().hasPrefix("attachment") == true || !response.canShowMIMEType {
            decisionHandler(.download)
        } else {
            decisionHandler(.allow)
        }
    }

    /// window.open und target=_blank: intern im selben Fenster, alles andere im Browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if isInternal(url) { webView.load(action.request) } else { openExternally(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { reveal() }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        reveal()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: Downloads (Blob-Exporte und /api/export/links.csv)

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        if let dir = env["SD_DOWNLOAD_DIR"] {
            let url = URL(fileURLWithPath: dir).appendingPathComponent(suggestedFilename)
            try? FileManager.default.removeItem(at: url)
            completionHandler(url)
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else {
                completionHandler(nil) // abgebrochen → WebKit verwirft den Download
                return
            }
            // Ersetzen hat der Dialog schon bestätigt; WKDownload schreibt nur in freie Pfade.
            try? FileManager.default.removeItem(at: url)
            completionHandler(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        let alert = NSAlert(error: error)
        alert.messageText = "Der Export konnte nicht gespeichert werden."
        alert.beginSheetModal(for: window)
    }

    // MARK: Brücke Web → nativ

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard origin.host == "127.0.0.1", origin.port == serverPort,
              let body = message.body as? [String: Any], let type = body["type"] as? String
        else { return }
        switch type {
        case "theme":
            if let theme = (body["theme"] as? String).flatMap(Theme.init(rawValue:)) { apply(theme) }
        case "copy":
            if let text = body["text"] as? String {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
        default:
            break
        }
    }

    // MARK: Menüaktionen

    @objc func reloadPage(_ sender: Any?) { webView.reload() }
    @objc func zoomIn(_ sender: Any?) { setZoom(webView.pageZoom + 0.1) }
    @objc func zoomOut(_ sender: Any?) { setZoom(webView.pageZoom - 0.1) }
    @objc func resetZoom(_ sender: Any?) { setZoom(1) }

    private func setZoom(_ zoom: CGFloat) {
        let value = (min(max(zoom, 0.5), 2) * 10).rounded() / 10
        webView.pageZoom = value
        UserDefaults.standard.set(value, forKey: "pageZoom")
    }

    @objc func showDataFolder(_ sender: Any?) {
        try? FileManager.default.createDirectory(at: server.dataDir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(server.dataDir)
    }

    private func buildMenu() -> NSMenu {
        let main = NSMenu()
        func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            holder.submenu = menu
            main.addItem(holder)
            return menu
        }
        func item(_ title: String, _ action: Selector?, _ key: String = "",
                  _ modifiers: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            item.target = target
            return item
        }

        _ = submenu(appName, [
            item("Über \(appName)", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("\(appName) ausblenden", #selector(NSApplication.hide(_:)), "h"),
            item("Andere ausblenden", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Alle einblenden", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("\(appName) beenden", #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = submenu("Ablage", [
            item("Crawl-Daten im Finder zeigen", #selector(showDataFolder(_:)), target: self),
        ])
        _ = submenu("Bearbeiten", [
            item("Widerrufen", Selector(("undo:")), "z"),
            item("Wiederholen", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Ausschneiden", #selector(NSText.cut(_:)), "x"),
            item("Kopieren", #selector(NSText.copy(_:)), "c"),
            item("Einsetzen", #selector(NSText.paste(_:)), "v"),
            item("Alles auswählen", #selector(NSText.selectAll(_:)), "a"),
        ])
        _ = submenu("Darstellung", [
            item("Neu laden", #selector(reloadPage(_:)), "r", target: self),
            .separator(),
            item("Vergrößern", #selector(zoomIn(_:)), "+", target: self),
            item("Verkleinern", #selector(zoomOut(_:)), "-", target: self),
            item("Originalgröße", #selector(resetZoom(_:)), "0", target: self),
            .separator(),
            item("Vollbild", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        let windowMenu = submenu("Fenster", [
            item("Im Dock ablegen", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoomen", #selector(NSWindow.performZoom(_:))),
        ])
        NSApp.windowsMenu = windowMenu
        return main
    }

    // MARK: Beenden

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        quitting = true
        server.stop()
        return .terminateNow
    }

    /// SIGTERM/SIGINT (kill, Strg-C im Terminal) wie ⌘Q behandeln, damit der Server sauber endet.
    private func handleTerminationSignals() {
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { MainActor.assumeIsolated { NSApp.terminate(nil) } }
            source.resume()
            signalSources.append(source)
        }
    }

    // MARK: Debug-Haken

    private func runSnapshotHook() async {
        guard let path = env["SD_SNAPSHOT_PATH"], !path.isEmpty else { return }
        let png = URL(fileURLWithPath: path)
        if let js = env["SD_EVAL_JS"], !js.isEmpty {
            var text: String
            do {
                let result = try await webView.callAsyncJavaScript(js, contentWorld: .page)
                text = Self.describe(result)
            } catch {
                text = "FEHLER: \(error)"
            }
            try? Data((text + "\n").utf8).write(to: png.appendingPathExtension("txt"))
        }
        let delay = Double(env["SD_SNAPSHOT_DELAY"] ?? "") ?? 3
        try? await Task.sleep(for: .milliseconds(Int(delay * 1000)))
        do {
            // Ganzes Fenster: Rahmen mit Titelleiste per cacheDisplay, Seiteninhalt per WebKit-Snapshot.
            let page = try await webView.takeSnapshot(configuration: nil)
            guard let frameView = window.contentView?.superview,
                  let rep = frameView.bitmapImageRepForCachingDisplay(in: frameView.bounds)
            else { throw CocoaError(.fileWriteUnknown) }
            frameView.cacheDisplay(in: frameView.bounds, to: rep)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
            page.draw(in: webView.convert(webView.bounds, to: frameView))
            NSGraphicsContext.restoreGraphicsState()
            guard let data = rep.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
            try data.write(to: png)
            NSLog("Snapshot: %@", png.path)
        } catch {
            NSLog("Snapshot fehlgeschlagen: %@", String(describing: error))
        }
        if env["SD_SNAPSHOT_QUIT"] == "1" { NSApp.terminate(nil) }
    }

    private static func describe(_ value: Any?) -> String {
        guard let value, !(value is NSNull) else { return "null" }
        if let string = value as? String { return string }
        if JSONSerialization.isValidJSONObject(value),
           let data = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys]) {
            return String(decoding: data, as: UTF8.self)
        }
        return String(describing: value)
    }
}

// MARK: - Start

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    app.run()
}
