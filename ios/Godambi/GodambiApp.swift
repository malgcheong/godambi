// 고담비 아이폰 앱의 시작점.
//
// 처음에는 연결 화면(ConnectView)을, 맥과 이었거나 둘러보기를 고르면 3D 화면(WorldScreen)을 띄운다.
// 이은 맥의 주소는 이 기기에만 기억한다(로그인·계정 없음). 여러 대를 기억하고, 화면 안의 PC 고르기로 옮겨 다닌다.

import SwiftUI

@main
struct GodambiApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var model = AppModel()

  var body: some Scene {
    WindowGroup {
      Group {
        if let target = model.target {
          // 붙을 곳이 바뀌면 화면을 새로 만든다(웹 화면은 만들 때 한 번만 주소를 받는다).
          WorldScreen(target: target).id(target)
        } else {
          ConnectView()
        }
      }
      // 이미 붙어 있는 채로 PC 를 더할 때: 연결 화면을 위에 덮고, 닫으면 하던 화면으로 돌아간다.
      .fullScreenCover(isPresented: $model.adding) {
        ConnectView(canClose: true).environmentObject(model)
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
enum Target: Hashable {
  /// 짝지은 맥의 고담비(Tailscale 망 안의 https 주소).
  case server(URL)
  /// 맥 없이 앱 안의 가짜 데몬으로 둘러보기.
  case demo
}

@MainActor
final class AppModel: ObservableObject {
  /// 지금 붙어 있는(마지막으로 붙은) 맥.
  nonisolated private static let serverKey = "server"
  /// 기억한 맥 모두(붙은 순서).
  nonisolated private static let serversKey = "servers"

  @Published var target: Target?
  /// 기억한 맥. 화면 안의 PC 고르기에 이 차례로 보인다.
  @Published private(set) var servers: [URL] = []
  /// PC 를 더하려고 연결 화면을 위에 띄웠는가.
  @Published var adding = false

  /// 기억한 맥 주소. 잠금 화면에서 승인에 답할 때처럼 화면 없이 깨어났을 때도 쓴다.
  nonisolated static func savedServer() -> URL? {
    UserDefaults.standard.string(forKey: serverKey).flatMap(URL.init(string:))
  }

  /// 기억한 맥 모두(지금 붙은 것이 맨 앞). 잠금 화면에서 답할 때 어느 맥의 알림인지 몰라 차례로 두드린다.
  nonisolated static func savedServers() -> [URL] {
    let all = (UserDefaults.standard.stringArray(forKey: serversKey) ?? []).compactMap(URL.init(string:))
    guard let current = savedServer() else { return all }
    return [current] + all.filter { $0 != current }
  }

  init() {
    // 옛 판은 한 대만 기억했다. 그 한 대를 목록의 첫 줄로 삼는다.
    servers = (UserDefaults.standard.stringArray(forKey: Self.serversKey) ?? []).compactMap(URL.init(string:))
    if let current = Self.savedServer(), !servers.contains(current) { servers.append(current) }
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
      // `-servers "<주소> <주소>"` 는 기억한 맥 목록을 이번 실행에만 그렇게 본다(저장하지 않는다).
      if let at = args.firstIndex(of: "-servers"), at + 1 < args.count {
        servers = args[at + 1].split(separator: " ").compactMap { Pairing.server(from: String($0)) }
      }
      if let at = args.firstIndex(of: "-server"), at + 1 < args.count, let server = Pairing.server(from: args[at + 1]) {
        if !servers.contains(server) { servers.append(server) }
        target = .server(server)
        return
      }
    #endif
    if let text = UserDefaults.standard.string(forKey: Self.serverKey), let url = URL(string: text) {
      target = .server(url)
    }
  }

  /// 그 맥에 붙는다. 처음 보는 맥이면 기억해 둔다.
  func connect(_ server: URL) {
    if !servers.contains(server) { servers.append(server) }
    UserDefaults.standard.set(servers.map(\.absoluteString), forKey: Self.serversKey)
    UserDefaults.standard.set(server.absoluteString, forKey: Self.serverKey)
    adding = false
    target = .server(server)
  }

  /// 그 맥을 잊는다. 지금 붙어 있던 맥이면 남은 맥으로 옮기고, 남은 것이 없으면 연결 화면으로 간다.
  func forget(_ server: URL) {
    servers.removeAll { $0 == server }
    UserDefaults.standard.set(servers.map(\.absoluteString), forKey: Self.serversKey)
    guard target == .server(server) || Self.savedServer() == server else { return }
    if let next = servers.first {
      connect(next)
    } else {
      UserDefaults.standard.removeObject(forKey: Self.serverKey)
      if target == .server(server) { target = nil }
    }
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
    adding = false
    target = .demo
  }

  /// 둘러보기를 끝낸다. 기억한 맥이 있으면 거기로, 없으면 연결 화면으로 돌아간다.
  func exitDemo() {
    target = Self.savedServer().map(Target.server)
  }
}
