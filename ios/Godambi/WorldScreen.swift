// 3D 화면: 앱에 넣은 web/world 를 WKWebView 로 띄운다.
//
// 짝지은 맥이면 `?ws=wss://<맥 주소>/` 로 그 데몬에, 둘러보기면 `?ws=demo:cycle` 로 화면 안의 가짜 데몬에 붙는다.
// 어디에 붙었는지 보이고 PC 를 바꾸는 것은 웹 화면 머리 줄의 PC 고르기가 한다(web/world/src/ui/Remote.tsx AppServerSwitch).
// 앱은 기억한 맥 목록을 `window.__godambiApp` 으로 넘기고, 화면이 보낸 말(옮기기·더하기·빼기·둘러보기 끝내기)을 받아 한다.

import SwiftUI
import WebKit

struct WorldScreen: View {
  let target: Target
  @EnvironmentObject private var model: AppModel
  @ObservedObject private var opener = OpenRequest.shared
  @State private var reloadToken = 0

  var body: some View {
    WorldWebView(target: target, servers: model.servers, reloadToken: reloadToken, openMember: isDemo ? nil : opener.memberId) { action in
      switch action {
      case .switchTo(let server): if model.servers.contains(server) { model.connect(server) }
      case .add: model.adding = true
      case .forget(let server): model.forget(server)
      case .exitDemo: model.exitDemo()
      case .reload: reloadToken += 1
      }
    }
    // 화면이 상태 줄 뒤까지 채운다. 웹 화면이 위쪽 안전 구역만큼 스스로 띄운다(viewport-fit=cover, ui.css 의 safe-area-inset-top).
    // 가로로 눕혔을 때 옆쪽(카메라 구멍)은 비워 둔다.
    .ignoresSafeArea(edges: [.top, .bottom])
    .background(Color(red: 0.16, green: 0.12, blue: 0.10).ignoresSafeArea())
  }

  private var isDemo: Bool { target == .demo }
}

/// 웹 화면의 PC 고르기가 앱에 시키는 일.
enum AppAction {
  case switchTo(URL)
  case add
  case forget(URL)
  case exitDemo
  case reload
}

struct WorldWebView: UIViewRepresentable {
  let target: Target
  /// 기억한 맥 목록. 페이지가 뜰 때 넘긴다.
  let servers: [URL]
  let reloadToken: Int
  /// 알림을 눌러 열라고 한 세션. 페이지에 넘기면 비운다.
  let openMember: String?
  let act: (AppAction) -> Void

  func makeCoordinator() -> Coordinator { Coordinator() }

  /// 페이지가 읽는 앱 정보: 둘러보기인지, 지금 붙은 맥, 기억한 맥 목록.
  private var appInfo: String {
    var info: [String: Any] = [
      "demo": target == .demo,
      "servers": servers.map { ["url": $0.absoluteString, "name": Pairing.shortName($0)] },
    ]
    if case .server(let url) = target { info["current"] = url.absoluteString }
    let json = (try? JSONSerialization.data(withJSONObject: info)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    let safe = json.replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    return "window.__godambiApp=\(safe);"
  }

  private func passOpen(to webView: WKWebView, _ coordinator: Coordinator) {
    guard let id = openMember else { return }
    coordinator.open(id, in: webView)
    // 화면을 그리는 중에 바꾸지 않도록 한 박자 뒤에 비운다.
    DispatchQueue.main.async { if OpenRequest.shared.memberId == id { OpenRequest.shared.memberId = nil } }
  }

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    let daemon: URL? = if case .server(let url) = target { url } else { nil }
    config.setURLSchemeHandler(AppSchemeHandler(daemon: daemon), forURLScheme: AppSchemeHandler.scheme)
    config.userContentController.addUserScript(WKUserScript(source: appInfo, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    // 상태 줄 뒤까지 그리게 한다(브라우저에서 여는 화면은 그대로 두려고 앱에서만 붙인다).
    let cover = "document.querySelector('meta[name=viewport]')?.setAttribute('content','width=device-width, initial-scale=1, viewport-fit=cover');"
    config.userContentController.addUserScript(WKUserScript(source: cover, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    config.userContentController.add(context.coordinator, name: "godambi")
    context.coordinator.act = act
    config.allowsInlineMediaPlayback = true
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    let webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = context.coordinator
    webView.uiDelegate = context.coordinator
    webView.isOpaque = false
    webView.backgroundColor = UIColor(red: 0.86, green: 0.91, blue: 0.88, alpha: 1)
    webView.scrollView.bounces = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.scrollView.delegate = context.coordinator
    #if DEBUG
      webView.isInspectable = true
    #endif
    context.coordinator.lastReload = reloadToken
    context.coordinator.watchKeyboard(for: webView)
    webView.load(URLRequest(url: pageURL))
    passOpen(to: webView, context.coordinator)
    return webView
  }

  func updateUIView(_ webView: WKWebView, context: Context) {
    context.coordinator.act = act
    if context.coordinator.lastReload != reloadToken {
      context.coordinator.lastReload = reloadToken
      context.coordinator.loaded = false
      webView.load(URLRequest(url: pageURL))
    }
    passOpen(to: webView, context.coordinator)
  }

  /// 둘러보기 장면. 출시 빌드는 늘 cycle. 시험용 `-demo-scene <장면>` 은 스토어 스크린샷처럼 한 장면만 볼 때 쓴다(장면 이름은 web/world/mock/mock-daemon.mjs).
  private static var demoScene: String {
    #if DEBUG
      let args = ProcessInfo.processInfo.arguments
      if let at = args.firstIndex(of: "-demo-scene"), at + 1 < args.count { return args[at + 1] }
    #endif
    return "cycle"
  }

  private var pageURL: URL {
    let socket: String =
      switch target {
      case .demo: "demo:\(Self.demoScene)"
      case .server(let url): Pairing.socket(for: url)
      }
    var parts = URLComponents(string: "\(AppSchemeHandler.origin)/index.html")!
    parts.queryItems = [URLQueryItem(name: "ws", value: socket)]
    return parts.url!
  }

  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIScrollViewDelegate {
    /// 키보드가 뜨면 웹뷰가 글 칸을 보이게 하려고 문서를 밀어 올리고, 내려갈 때 다시 밀어 내린다.
    /// 페이지가 키보드 위 높이에 맞춰 스스로 줄어드니(viewport.ts) 밀어 올릴 필요가 없다. 밀리면 줄어든 대화 창이 키보드를 따라 오르내린다.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
      guard scrollView.zoomScale <= scrollView.minimumZoomScale + 0.01, scrollView.contentOffset != .zero else { return }
      scrollView.contentOffset = .zero
    }

    var lastReload = 0
    var act: (AppAction) -> Void = { _ in }

    // 화면의 PC 고르기가 보낸 말. 리포트처럼 화면 안에 띄운 다른 문서(iframe)가 보낸 것은 듣지 않는다.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
      let server = (body["url"] as? String).flatMap(URL.init(string:))
      switch type {
      case "switch": if let server { act(.switchTo(server)) }
      case "forget": if let server { act(.forget(server)) }
      case "add": act(.add)
      case "exit_demo": act(.exitDemo)
      case "reload": act(.reload)
      default: break
      }
    }

    /// 키보드가 올라오고 내려가기 시작하는 순간을 페이지에 알린다(web/world/src/viewport.ts 의 godambi-keyboard).
    /// 페이지는 보이는 곳 높이가 바뀐 것을 키보드가 다 내려간 뒤에야 알게 돼서, 그것만 기다리면 대화 창이 한 박자 늦게 펴진다.
    private var keyboardWatch: [NSObjectProtocol] = []
    func watchKeyboard(for webView: WKWebView) {
      let center = NotificationCenter.default
      keyboardWatch = [(UIResponder.keyboardWillHideNotification, "hide"), (UIResponder.keyboardWillShowNotification, "show")].map { name, what in
        center.addObserver(forName: name, object: nil, queue: .main) { [weak webView] _ in
          webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('godambi-keyboard',{detail:'\(what)'}))")
        }
      }
    }
    deinit { keyboardWatch.forEach(NotificationCenter.default.removeObserver) }

    /// 페이지가 다 떴는지. 뜨기 전에 온 「세션 열기」 는 pendingOpen 에 두었다가 뜨면 넘긴다.
    var loaded = false
    private var pendingOpen: String?

    /// 페이지에 그 세션 대화를 열라고 한다. 페이지는 구성원을 받기 전이면 받을 때까지 기억해 둔다(main.ts openPending).
    func open(_ memberId: String, in webView: WKWebView) {
      guard loaded else {
        pendingOpen = memberId
        return
      }
      guard let data = try? JSONEncoder().encode(memberId), let id = String(data: data, encoding: .utf8) else { return }
      let safe = id.replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
      // 페이지 모듈이 아직 돌기 전이면 메시지는 듣는 쪽 없이 사라진다. 그래서 전역에도 적어 두면 페이지가 처음에 읽는다(main.ts).
      webView.evaluateJavaScript("window.__godambiOpen=\(safe);window.postMessage({type:'open',memberId:\(safe)},'*');")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      loaded = true
      #if DEBUG
        // 시험용: `-eval <자바스크립트>` 는 화면이 뜨고 4초 뒤에 그 글을 돌린다(시뮬레이터에서 탭을 눌러 본 모습을 찍을 때).
        let args = ProcessInfo.processInfo.arguments
        if let at = args.firstIndex(of: "-eval"), at + 1 < args.count {
          let js = args[at + 1]
          DispatchQueue.main.asyncAfter(deadline: .now() + 4) { webView.evaluateJavaScript(js) }
        }
      #endif
      if let id = pendingOpen {
        pendingOpen = nil
        open(id, in: webView)
      }
    }

    // 고담비 화면 밖으로 가는 링크는 Safari 로.
    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      guard let url = action.request.url else { return decisionHandler(.allow) }
      if url.scheme == AppSchemeHandler.scheme || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
        return decisionHandler(.allow)
      }
      if action.targetFrame?.isMainFrame ?? true {
        UIApplication.shared.open(url)
        return decisionHandler(.cancel)
      }
      decisionHandler(.allow)
    }

    func webView(
      _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
      for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
      if let url = action.request.url, url.scheme != AppSchemeHandler.scheme { UIApplication.shared.open(url) }
      return nil
    }

    // 화면을 그리는 프로세스가 죽으면(메모리 부족 등) 다시 띄운다.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      webView.reload()
    }

    func webView(
      _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
      initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
    ) {
      let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "확인", style: .default) { _ in completionHandler() })
      present(alert, from: webView, otherwise: completionHandler)
    }

    func webView(
      _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
      initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
    ) {
      let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "취소", style: .cancel) { _ in completionHandler(false) })
      alert.addAction(UIAlertAction(title: "확인", style: .default) { _ in completionHandler(true) })
      present(alert, from: webView) { completionHandler(false) }
    }

    private func present(_ alert: UIAlertController, from webView: WKWebView, otherwise: @escaping () -> Void) {
      var top = webView.window?.rootViewController
      while let next = top?.presentedViewController { top = next }
      guard let top else { return otherwise() }
      top.present(alert, animated: true)
    }
  }
}
