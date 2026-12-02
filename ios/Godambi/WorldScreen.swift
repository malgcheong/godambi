// 3D 화면: 앱에 넣은 web/world 를 WKWebView 로 띄운다.
//
// 짝지은 맥이면 `?ws=wss://<맥 주소>/` 로 그 데몬에, 둘러보기면 `?ws=demo:cycle` 로 화면 안의 가짜 데몬에 붙는다.
// 위에 얇은 띠를 두어 어디에 붙었는지 보이고, 연결을 바꾸거나 새로 고칠 수 있게 한다.

import SwiftUI
import WebKit

struct WorldScreen: View {
  let target: Target
  @EnvironmentObject private var model: AppModel
  @ObservedObject private var opener = OpenRequest.shared
  @State private var reloadToken = 0

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Circle().fill(isDemo ? Color.orange : Color.green).frame(width: 8, height: 8)
        Text(title).font(.subheadline.weight(.semibold)).lineLimit(1)
        Spacer()
        Menu {
          Button("새로 고침", systemImage: "arrow.clockwise") { reloadToken += 1 }
          Button(isDemo ? "둘러보기 끝내기" : "연결 바꾸기", systemImage: "link") { model.disconnect() }
        } label: {
          Image(systemName: "ellipsis.circle").font(.title3).padding(.vertical, 6)
        }
        .accessibilityLabel("메뉴")
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 4)
      .background(.bar)

      WorldWebView(target: target, reloadToken: reloadToken, openMember: isDemo ? nil : opener.memberId)
        .ignoresSafeArea(edges: .bottom)
    }
  }

  private var isDemo: Bool { target == .demo }

  private var title: String {
    switch target {
    case .demo: return "둘러보기 · 맥 없이 보는 예시"
    case .server(let url): return Pairing.shortName(url)
    }
  }
}

struct WorldWebView: UIViewRepresentable {
  let target: Target
  let reloadToken: Int
  /// 알림을 눌러 열라고 한 세션. 페이지에 넘기면 비운다.
  let openMember: String?

  func makeCoordinator() -> Coordinator { Coordinator() }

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
    config.allowsInlineMediaPlayback = true
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    let webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = context.coordinator
    webView.uiDelegate = context.coordinator
    webView.isOpaque = false
    webView.backgroundColor = UIColor(red: 0.86, green: 0.91, blue: 0.88, alpha: 1)
    webView.scrollView.bounces = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    #if DEBUG
      webView.isInspectable = true
    #endif
    context.coordinator.lastReload = reloadToken
    webView.load(URLRequest(url: pageURL))
    passOpen(to: webView, context.coordinator)
    return webView
  }

  func updateUIView(_ webView: WKWebView, context: Context) {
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

  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
    var lastReload = 0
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
