import Cocoa
import WebKit
class Delegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    var process: Process?
    var window: NSWindow!
    var browser: WKWebView!
    var timer: Timer?
    var attempts = 0
    var portFile: URL!
    func applicationDidFinishLaunching(_ notification: Notification) {
        let resources = Bundle.main.resourceURL!
        let data = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/CleanCut")
        try? FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
        portFile = FileManager.default.temporaryDirectory.appendingPathComponent("cleancut-\(UUID().uuidString).port")
        let task = Process()
        task.executableURL = resources.appendingPathComponent("Python/bin/python3.13")
        task.arguments = [resources.appendingPathComponent("entry.py").path, portFile.path]
        var env = ProcessInfo.processInfo.environment
        env.removeValue(forKey: "PYTHONPATH"); env.removeValue(forKey: "PYTHONHOME")
        env["PYTHONHOME"] = resources.appendingPathComponent("Python").path
        env["PYTHONPATH"] = resources.appendingPathComponent("packages").path
        env["PYTHONNOUSERSITE"] = "1"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        task.environment = env
        let log = data.appendingPathComponent("desktop.log")
        FileManager.default.createFile(atPath: log.path, contents: nil)
        let handle = try? FileHandle(forWritingTo: log)
        task.standardError = handle; task.standardOutput = handle
        do { try task.run(); process = task } catch { fail("无法启动本机服务：\(error)"); return }
        window = NSWindow(contentRect: NSRect(x:0,y:0,width:1240,height:820), styleMask:[.titled,.closable,.miniaturizable,.resizable], backing:.buffered, defer:false)
        window.title = "CleanCut"; window.center()
        let config = WKWebViewConfiguration()
        browser = WKWebView(frame: window.contentView!.bounds, configuration: config)
        browser.autoresizingMask = [.width,.height]; browser.uiDelegate = self; browser.navigationDelegate = self
        window.contentView!.addSubview(browser); window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        timer = Timer.scheduledTimer(withTimeInterval:0.4,repeats:true) { [weak self] _ in self?.connect() }
    }
    func connect() {
        attempts += 1
        if attempts > 150 || process?.isRunning == false { timer?.invalidate(); fail("本机服务未能启动。请查看 ~/Library/Application Support/CleanCut/desktop.log"); return }
        guard let port = try? String(contentsOf: portFile, encoding:.utf8), let url = URL(string:"http://127.0.0.1:\(port)/api/health") else { return }
        URLSession.shared.dataTask(with:url) { [weak self] data,response,error in
            guard error == nil, (response as? HTTPURLResponse)?.statusCode == 200 else { return }
            DispatchQueue.main.async { guard let self = self, self.timer != nil else{return}; self.timer?.invalidate(); self.timer=nil; self.browser.load(URLRequest(url:URL(string:"http://127.0.0.1:\(port)/")!)); try? FileManager.default.removeItem(at:self.portFile) }
        }.resume()
    }
    func webView(_ webView:WKWebView, decidePolicyFor response:WKNavigationResponse, decisionHandler:@escaping(WKNavigationResponsePolicy)->Void) {
        let headers=(response.response as? HTTPURLResponse)?.allHeaderFields ?? [:]
        let attachment=headers.contains { String(describing:$0.key).lowercased() == "content-disposition" && String(describing:$0.value).lowercased().contains("attachment") }
        decisionHandler(attachment ? .download : .allow)
    }
    func webView(_ webView:WKWebView, navigationResponse:WKNavigationResponse, didBecome download:WKDownload) { download.delegate=self }
    func webView(_ webView:WKWebView, navigationAction:WKNavigationAction, didBecome download:WKDownload) { download.delegate=self }
    func download(_ download:WKDownload, decideDestinationUsing response:URLResponse, suggestedFilename:String, completionHandler:@escaping(URL?)->Void) {
        let panel=NSSavePanel(); panel.nameFieldStringValue=suggestedFilename
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func download(_ download:WKDownload, didFailWithError error:Error, resumeData:Data?) { let alert=NSAlert();alert.messageText="导出失败：\(error.localizedDescription)";alert.runModal() }
    func webView(_ webView:WKWebView, runOpenPanelWith parameters:WKOpenPanelParameters, initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping([URL]?)->Void) {
        let panel=NSOpenPanel();panel.allowsMultipleSelection=parameters.allowsMultipleSelection;panel.canChooseDirectories=false
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView:WKWebView, runJavaScriptAlertPanelWithMessage message:String, initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping()->Void) { let alert=NSAlert();alert.messageText=message;alert.runModal();completionHandler() }
    func webView(_ webView:WKWebView, runJavaScriptConfirmPanelWithMessage message:String, initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping(Bool)->Void) { let alert=NSAlert();alert.messageText=message;alert.addButton(withTitle:"确定");alert.addButton(withTitle:"取消");completionHandler(alert.runModal() == .alertFirstButtonReturn) }
    func fail(_ message:String) { let alert=NSAlert(); alert.messageText=message; alert.runModal(); NSApp.terminate(nil) }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { return true }
    func applicationWillTerminate(_ notification:Notification) { timer?.invalidate(); process?.terminate(); if let file=portFile { try? FileManager.default.removeItem(at:file) } }
    @available(macOS 12.0, *)
    func webView(_ webView:WKWebView, requestMediaCapturePermissionFor origin:WKSecurityOrigin, initiatedByFrame frame:WKFrameInfo, type:WKMediaCaptureType, decisionHandler:@escaping(WKPermissionDecision)->Void) { decisionHandler(origin.host == "127.0.0.1" ? .prompt : .deny) }
}
let app=NSApplication.shared
let delegate=Delegate()
app.delegate=delegate
app.setActivationPolicy(.regular)
app.run()
