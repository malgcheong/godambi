// 고담비.app 의 창. Finder·Dock 에서 앱을 누르면 이것이 돈다.
//
// 1. 옆의 `godambi` 실행기(crates/nh-cli/src/bin/godambi.rs)를 GODAMBI_NO_OPEN=1 로 불러
//    데몬이 없으면 띄우게 하고, 화면 주소를 받는다. 실패하면 실행기가 알림 창을 띄우고 이 앱도 끝난다.
// 2. 그 주소를 macOS 기본 웹 화면(WKWebView)에 띄운다. 브라우저 탭이 아니라 고담비 창으로 뜬다.
//
// 웹 화면과의 약속은 Windows 앱(nh-app)과 같다: 페이지는 `window.ipc.postMessage(JSON)` 로
//   {type:"notify", title, body}   일이 끝났거나 막혔다 → 창이 앞에 없을 때만 macOS 알림
//   {type:"title_color", color}    화면 맨 윗줄 색 → 제목 줄을 같은 색으로
// 을 보낸다. 모르는 메시지는 버린다.
//
// 창을 닫아도 앱은 Dock 에 남고(알림이 계속 온다), Dock 아이콘을 누르면 창이 다시 뜬다. ⌘Q 로 끝낸다.
// 데몬은 실행기가 따로 띄우므로 이 앱을 끝내도 구성원 세션은 계속 돈다.

import AppKit
import UserNotifications
import WebKit

private let appName = "고담비"

// 페이지가 뜨기 전에 넣는 다리: wry(Windows 앱)와 같은 이름 `window.ipc` 로 보낸다.
private let bridgeScript = """
(() => {
  if (window.ipc) return;
  const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ipc;
  if (!handler) return;
  window.ipc = { postMessage: (body) => handler.postMessage(String(body)) };
})();
"""

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
  WKScriptMessageHandler, WKDownloadDelegate, UNUserNotificationCenterDelegate, NSWindowDelegate
{
  private var window: NSWindow!
  private var webView: WKWebView!
  private var homeURL: URL!
  /// 이 컴퓨터의 데몬 화면. 다른 PC 로 옮겨 갔다가 돌아올 곳.
  private var localURL: URL!
  private var loadRetries = 0
  private var notificationsAllowed = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    buildWindow()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    // 데몬이 없으면 뜨기까지 몇 초 걸린다. 창은 먼저 보이고 그동안 뒤에서 기다린다.
    DispatchQueue.global(qos: .userInitiated).async {
      let url = self.startDaemon()
      DispatchQueue.main.async {
        guard let url else {
          NSApp.terminate(nil)
          return
        }
        self.homeURL = url
        self.localURL = url
        self.webView.load(URLRequest(url: url))
        self.setUpNotifications()
      }
    }
  }

  // 창을 닫아도 끝내지 않는다. Dock 을 누르면 다시 띄운다.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { window?.makeKeyAndOrderFront(nil) }
    return true
  }

  // MARK: 데몬

  /// 실행기에게 데몬을 맡기고 화면 주소를 받는다.
  private func startDaemon() -> URL? {
    let launcher = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/godambi")
    let process = Process()
    process.executableURL = launcher
    var env = ProcessInfo.processInfo.environment
    env["GODAMBI_NO_OPEN"] = "1"
    process.environment = env
    let out = Pipe()
    process.standardOutput = out
    do {
      try process.run()
    } catch {
      DispatchQueue.main.sync {
        alert("고담비를 시작하지 못했어요", "\(launcher.path)\n\(error.localizedDescription)")
      }
      return nil
    }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    // 실패하면 실행기가 이미 까닭을 알림 창으로 보였다.
    guard process.terminationStatus == 0 else { return nil }
    let text = String(decoding: data, as: UTF8.self)
    guard let line = text.split(whereSeparator: \.isNewline).last,
      let url = URL(string: line.trimmingCharacters(in: .whitespaces))
    else {
      DispatchQueue.main.sync { alert("화면 주소를 받지 못했어요", text) }
      return nil
    }
    return url
  }

  // MARK: 창

  private func buildWindow() {
    let config = WKWebViewConfiguration()
    let controller = WKUserContentController()
    controller.addUserScript(
      WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    controller.add(WeakHandler(self), name: "ipc")
    config.userContentController = controller
    if #available(macOS 12.3, *) { config.preferences.isElementFullscreenEnabled = true }

    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsMagnification = true
    webView.allowsBackForwardNavigationGestures = false
    if #available(macOS 13.3, *) { webView.isInspectable = true }
    // 처음 뜰 때 하얗게 번쩍이지 않게 화면 배경색(먹색)을 깐다.
    webView.setValue(false, forKey: "drawsBackground")

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
      // 제목 줄은 투명하게 두고 창 배경색(=페이지 맨 윗줄 색)이 비치게 한다. 화면은 제목 줄 아래부터.
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    window.title = appName
    window.titlebarAppearsTransparent = true
    window.backgroundColor = NSColor(red: 0x1b / 255, green: 0x1d / 255, blue: 0x22 / 255, alpha: 1)
    window.minSize = NSSize(width: 480, height: 360)
    window.contentView = webView
    window.delegate = self
    window.isReleasedWhenClosed = false
    window.center()
    window.setFrameAutosaveName("GodambiMain")
    window.tabbingMode = .disallowed
  }

  /// 페이지가 알려 준 맨 윗줄 색으로 제목 줄을 칠한다.
  private func setTitleColor(_ hex: String) {
    var value: UInt64 = 0
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard digits.count == 6, Scanner(string: digits).scanHexInt64(&value) else { return }
    let color = NSColor(
      srgbRed: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
      blue: CGFloat(value & 0xff) / 255, alpha: 1)
    window.backgroundColor = color
    // 밝은 색이면 제목 글자를 어둡게.
    let brightness = color.redComponent * 0.299 + color.greenComponent * 0.587 + color.blueComponent * 0.114
    window.appearance = NSAppearance(named: brightness > 0.6 ? .aqua : .darkAqua)
  }

  // MARK: 페이지 → 앱

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? String, let data = body.data(using: .utf8),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let type = object["type"] as? String
    else { return }
    switch type {
    case "notify":
      notify(title: object["title"] as? String ?? appName, body: object["body"] as? String ?? "")
    case "title_color":
      if let color = object["color"] as? String { setTitleColor(color) }
    default:
      break
    }
  }

  // MARK: 알림

  private func setUpNotifications() {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
      DispatchQueue.main.async { self.notificationsAllowed = granted }
    }
  }

  /// 창이 맨 앞에 있지 않을 때만 띄운다. 보고 있으면 화면 안 알림으로 충분하다.
  private func notify(title: String, body: String) {
    if NSApp.isActive && window.isVisible && window.isKeyWindow { return }
    if !window.isVisible || !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    guard notificationsAllowed else { return }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request)
  }

  // 알림을 누르면 창을 앞으로.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    DispatchQueue.main.async {
      self.window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
    completionHandler()
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound])
  }

  // MARK: 이동·링크

  private func isHome(_ url: URL?) -> Bool {
    guard let url, let home = homeURL else { return false }
    if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return true }
    return url.host == home.host && url.port == home.port
  }

  /// 페이지가 스스로 옮겨 가는 것인가: 서버 목록을 # 뒤에 실은 웹 주소이고, 글 속 링크를 누른 것이 아닐 때만.
  private func isServerMove(_ action: WKNavigationAction) -> Bool {
    guard let url = action.request.url, url.scheme == "https" || url.scheme == "http" else { return false }
    return action.navigationType != .linkActivated && (url.fragment ?? "").hasPrefix("servers=")
  }

  private func originURL(_ url: URL) -> URL? {
    guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
    parts.path = "/"
    parts.query = nil
    parts.fragment = nil
    return parts.url
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.shouldPerformDownload {
      decisionHandler(.download)
      return
    }
    // 다른 PC 의 고담비로 옮겨 가기(web/world/src/servers.ts switchTo): 앱 안에서 그대로 옮기고, 거기를 새 집으로 삼는다.
    if let url = navigationAction.request.url, navigationAction.targetFrame?.isMainFrame ?? true,
      !isHome(url), isServerMove(navigationAction), let origin = originURL(url)
    {
      homeURL = origin
      loadRetries = 0
      decisionHandler(.allow)
      return
    }
    // 고담비 화면 밖으로 가는 링크는 기본 브라우저로 넘긴다.
    if let url = navigationAction.request.url, navigationAction.targetFrame?.isMainFrame ?? true,
      !isHome(url)
    {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
  }

  // target=_blank·window.open: 앱 안에 새 창을 띄우지 않고 기본 브라우저로.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url {
      if isHome(url) { webView.load(URLRequest(url: url)) } else { NSWorkspace.shared.open(url) }
    }
    return nil
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loadRetries = 0
    if let dir = ProcessInfo.processInfo.environment["GODAMBI_SNAPSHOT_DIR"] { snapshot(into: dir) }
  }

  /// 시험용: 다 뜨고 몇 초 뒤 창 안 화면과 다리 상태를 파일로 남긴다(화면 캡처 권한이 없어도 된다).
  private func snapshot(into dir: String) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
      self.webView.takeSnapshot(with: nil) { image, _ in
        if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:])
        {
          try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("window.png"))
        }
      }
      let probe = "JSON.stringify({ipc: typeof window.ipc, title: document.title, canvas: !!document.querySelector('canvas'), w: innerWidth, h: innerHeight})"
      self.webView.evaluateJavaScript(probe) { result, error in
        let text = (result as? String) ?? "error: \(String(describing: error))"
        try? text.write(toFile: dir + "/probe.json", atomically: true, encoding: .utf8)
      }
    }
  }

  // 데몬이 막 뜨는 중이면 잠깐 뒤 다시 연다.
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
  ) {
    // 옮겨 간 PC 가 답하지 않으면 이 컴퓨터로 돌아온다.
    if let local = localURL, let home = homeURL, home != local {
      homeURL = local
      loadRetries = 0
      webView.load(URLRequest(url: local))
      alert("그 PC의 고담비를 열지 못했어요", "\(home.host ?? home.absoluteString)\n\(error.localizedDescription)\n이 컴퓨터로 돌아왔어요.", critical: false)
      return
    }
    guard loadRetries < 20 else {
      alert("화면을 열지 못했어요", error.localizedDescription)
      return
    }
    loadRetries += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      if let url = self.homeURL { webView.load(URLRequest(url: url)) }
    }
  }

  // 화면을 그리는 프로세스가 죽으면 다시 띄운다.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webView.reload()
  }

  // MARK: 페이지의 대화 상자·파일 고르기

  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    let panel = NSAlert()
    panel.messageText = appName
    panel.informativeText = message
    panel.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    let panel = NSAlert()
    panel.messageText = appName
    panel.informativeText = message
    panel.addButton(withTitle: "확인")
    panel.addButton(withTitle: "취소")
    panel.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void
  ) {
    let panel = NSAlert()
    panel.messageText = appName
    panel.informativeText = prompt
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = defaultText ?? ""
    panel.accessoryView = field
    panel.addButton(withTitle: "확인")
    panel.addButton(withTitle: "취소")
    panel.beginSheetModal(for: window) {
      completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil)
    }
  }

  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  // MARK: 내려받기(방 꾸미기 저장 등) → 다운로드 폴더

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) {
    download.delegate = self
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
    var target = folder.appendingPathComponent(suggestedFilename)
    let stem = target.deletingPathExtension().lastPathComponent
    let ext = target.pathExtension
    var n = 1
    while FileManager.default.fileExists(atPath: target.path) {
      n += 1
      let name = ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)"
      target = folder.appendingPathComponent(name)
    }
    completionHandler(target)
  }

  func downloadDidFinish(_ download: WKDownload) {
    NSSound(named: "Glass")?.play()
  }

  // MARK: 메뉴

  @objc private func reloadPage(_ sender: Any?) {
    if let url = homeURL, webView.url == nil { webView.load(URLRequest(url: url)) } else { webView.reload() }
  }

  @objc private func goLocal(_ sender: Any?) {
    guard let local = localURL else { return }
    homeURL = local
    loadRetries = 0
    webView.load(URLRequest(url: local))
  }

  @objc private func zoomIn(_ sender: Any?) { webView.pageZoom = min(webView.pageZoom + 0.1, 3) }
  @objc private func zoomOut(_ sender: Any?) { webView.pageZoom = max(webView.pageZoom - 0.1, 0.5) }
  @objc private func zoomReset(_ sender: Any?) { webView.pageZoom = 1 }

  @objc private func openInBrowser(_ sender: Any?) {
    if let url = webView.url ?? homeURL { NSWorkspace.shared.open(url) }
  }

  @objc private func showMainWindow(_ sender: Any?) {
    window.makeKeyAndOrderFront(nil)
  }

  private func buildMenu() {
    let main = NSMenu()

    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "\(appName)에 관하여", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "\(appName) 가리기", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    let others = appMenu.addItem(withTitle: "기타 가리기", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
    others.keyEquivalentModifierMask = [.command, .option]
    appMenu.addItem(withTitle: "모두 보기", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "\(appName) 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    main.addItem(submenu(appMenu, appName))

    // 편집 메뉴가 있어야 입력 칸에서 ⌘C·⌘V·⌘A 가 된다.
    let edit = NSMenu(title: "편집")
    edit.addItem(withTitle: "실행 취소", action: Selector(("undo:")), keyEquivalent: "z")
    let redo = edit.addItem(withTitle: "실행 복귀", action: Selector(("redo:")), keyEquivalent: "z")
    redo.keyEquivalentModifierMask = [.command, .shift]
    edit.addItem(.separator())
    edit.addItem(withTitle: "오려두기", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "복사하기", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "붙이기", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "모두 선택", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    main.addItem(submenu(edit, "편집"))

    let view = NSMenu(title: "보기")
    view.addItem(withTitle: "새로 고침", action: #selector(reloadPage(_:)), keyEquivalent: "r").target = self
    let local = view.addItem(withTitle: "이 컴퓨터로 돌아가기", action: #selector(goLocal(_:)), keyEquivalent: "l")
    local.keyEquivalentModifierMask = [.command, .shift]
    local.target = self
    view.addItem(.separator())
    view.addItem(withTitle: "실제 크기", action: #selector(zoomReset(_:)), keyEquivalent: "0").target = self
    view.addItem(withTitle: "확대", action: #selector(zoomIn(_:)), keyEquivalent: "+").target = self
    view.addItem(withTitle: "축소", action: #selector(zoomOut(_:)), keyEquivalent: "-").target = self
    view.addItem(.separator())
    view.addItem(withTitle: "브라우저에서 열기", action: #selector(openInBrowser(_:)), keyEquivalent: "").target = self
    let full = view.addItem(withTitle: "전체 화면", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
    full.keyEquivalentModifierMask = [.command, .control]
    main.addItem(submenu(view, "보기"))

    let windowMenu = NSMenu(title: "윈도우")
    windowMenu.addItem(withTitle: "최소화", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windowMenu.addItem(withTitle: "확대/축소", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    windowMenu.addItem(withTitle: "닫기", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowMenu.addItem(.separator())
    windowMenu.addItem(withTitle: appName, action: #selector(showMainWindow(_:)), keyEquivalent: "1").target = self
    main.addItem(submenu(windowMenu, "윈도우"))
    NSApp.windowsMenu = windowMenu

    NSApp.mainMenu = main
  }

  private func submenu(_ menu: NSMenu, _ title: String) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    menu.title = title
    item.submenu = menu
    return item
  }

  private func alert(_ title: String, _ message: String, critical: Bool = true) {
    let panel = NSAlert()
    panel.alertStyle = critical ? .critical : .warning
    panel.messageText = title
    panel.informativeText = message
    NSApp.activate(ignoringOtherApps: true)
    panel.runModal()
  }
}

/// WKUserContentController 는 받는 쪽을 강하게 붙잡는다. 앱 대리자가 풀리지 않게 한 겹 끼운다.
final class WeakHandler: NSObject, WKScriptMessageHandler {
  weak var target: WKScriptMessageHandler?
  init(_ target: WKScriptMessageHandler) { self.target = target }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    target?.userContentController(controller, didReceive: message)
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
