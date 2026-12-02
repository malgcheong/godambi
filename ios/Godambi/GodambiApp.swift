// 고담비 아이폰 앱의 시작점.
//
// 처음에는 연결 화면(ConnectView)을, 맥과 이었거나 둘러보기를 고르면 3D 화면(WorldScreen)을 띄운다.
// 이은 맥의 주소는 이 기기에만 기억한다(로그인·계정 없음).

import SwiftUI

@main
struct GodambiApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var model = AppModel()

  var body: some Scene {
    WindowGroup {
      Group {
        if let target = model.target {
          WorldScreen(target: target)
        } else {
          ConnectView()
        }
      }
      .environmentObject(model)
      .onOpenURL { model.open($0) }
      // 맥과 이으면 알림 등록(Push.swift). 둘러보기에서는 하지 않는다.
      .task(id: model.target) {
        if case .server(let url) = model.target { await PushRegistrar.shared.start(server: url) }
      }
    }
  }
}

/// 3D 화면이 붙을 곳.
enum Target: Equatable {
  /// 짝지은 맥의 고담비(Tailscale 망 안의 https 주소).
  case server(URL)
  /// 맥 없이 앱 안의 가짜 데몬으로 둘러보기.
  case demo
}

@MainActor
final class AppModel: ObservableObject {
  nonisolated private static let serverKey = "server"

  @Published var target: Target?

  /// 기억한 맥 주소. 잠금 화면에서 승인에 답할 때처럼 화면 없이 깨어났을 때도 쓴다.
  nonisolated static func savedServer() -> URL? {
    UserDefaults.standard.string(forKey: serverKey).flatMap(URL.init(string:))
  }

  init() {
    #if DEBUG
      // 시험용: `simctl launch … -demo` 는 둘러보기로, `-server <주소>` 는 그 맥으로 바로 연다.
      // `-open <세션 id>` 는 그 세션 알림을 누른 것처럼 대화를 연다. `-open-after <초>` 를 더하면 그만큼 뒤에 누른 것처럼 한다.
      let args = ProcessInfo.processInfo.arguments
      if let at = args.firstIndex(of: "-open"), at + 1 < args.count {
        let id = args[at + 1]
        if let d = args.firstIndex(of: "-open-after"), d + 1 < args.count, let sec = Double(args[d + 1]) {
          DispatchQueue.main.asyncAfter(deadline: .now() + sec) { OpenRequest.shared.memberId = id }
        } else {
          OpenRequest.shared.memberId = id
        }
      }
      if args.contains("-demo") {
        target = .demo
        return
      }
      if let at = args.firstIndex(of: "-server"), at + 1 < args.count, let server = Pairing.server(from: args[at + 1]) {
        target = .server(server)
        return
      }
    #endif
    if let text = UserDefaults.standard.string(forKey: Self.serverKey), let url = URL(string: text) {
      target = .server(url)
    }
  }

  func connect(_ server: URL) {
    UserDefaults.standard.set(server.absoluteString, forKey: Self.serverKey)
    target = .server(server)
  }

  /// 앱 링크. `godambi://pair?url=…` 는 그 맥과 잇고, `godambi://demo` 는 둘러보기를 연다.
  func open(_ url: URL) {
    if url.host == "demo" {
      startDemo()
    } else if let server = Pairing.server(from: url.absoluteString) {
      connect(server)
    }
  }

  func startDemo() {
    target = .demo
  }

  /// 연결 화면으로 돌아간다. 데모를 나가는 것이면 기억한 맥은 그대로 둔다.
  func disconnect() {
    if case .server = target { UserDefaults.standard.removeObject(forKey: Self.serverKey) }
    target = nil
  }
}
