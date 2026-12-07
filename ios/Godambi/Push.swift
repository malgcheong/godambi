// 알림: 짝지은 맥이 승인 대기·답 기다림·끝남·멈춤을 이 아이폰에 알린다.
//
// 등록 순서(맥과 이으면 저절로):
//   1. 알림 허락을 받고 Apple 에서 기기 토큰을 받는다.
//   2. 중계기(Info.plist GodambiPushRelay)에 토큰을 보내 「보내도 되는 표」를 받는다.
//      이때 App Attest 로 「App Store·TestFlight 에서 받은 진짜 고담비 앱」 임을 Apple 보증서로 보인다(attestation).
//   3. 맥 데몬에 표를 넘긴다(register_push_device). 데몬은 그 표로 중계기에 알림을 보낸다.
// 승인 알림을 길게 눌러 「허용」·「거절」 하면 앱이 잠깐 깨어 맥에 답을 보낸다(resolve_permission).
// 맥에 닿지 못하면 「앱을 열어 답해 주세요」 알림을 남긴다.
//
// 표는 토큰마다 한 번만 받아 이 기기에 둔다(같은 표로 다시 등록하면 데몬은 이름만 바꾼다).

import CryptoKit
import DeviceCheck
import UIKit
import UserNotifications

enum PushConfig {
  /// 중계기 주소. 비어 있으면 알림 등록을 하지 않는다.
  static var relay: URL? {
    guard let text = Bundle.main.object(forInfoDictionaryKey: "GodambiPushRelay") as? String,
      !text.trimmingCharacters(in: .whitespaces).isEmpty
    else { return nil }
    return URL(string: text)
  }

  /// Xcode 로 직접 깐 개발 빌드는 sandbox, TestFlight·App Store 빌드는 production 알림 길을 쓴다.
  static var apnsEnv: String {
    #if DEBUG
      return "sandbox"
    #else
      return "production"
    #endif
  }

  static let permissionCategory = "PERMISSION"
  static let allowAction = "ALLOW"
  static let denyAction = "DENY"
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    // 허용은 잠금을 풀어야 누를 수 있게 한다(명령을 허락하는 일이라).
    let allow = UNNotificationAction(identifier: PushConfig.allowAction, title: "허용", options: [.authenticationRequired])
    let deny = UNNotificationAction(identifier: PushConfig.denyAction, title: "거절", options: [.destructive])
    center.setNotificationCategories([
      UNNotificationCategory(identifier: PushConfig.permissionCategory, actions: [allow, deny], intentIdentifiers: [])
    ])
    return true
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    let token = deviceToken.map { String(format: "%02x", $0) }.joined()
    Task { @MainActor in await PushRegistrar.shared.gotToken(token) }
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    NSLog("고담비 알림 등록 실패: %@", error.localizedDescription)
  }

  // 앱을 보고 있을 때도 알림을 띄운다.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    [.banner, .list, .sound]
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let action = response.actionIdentifier
    let info = response.notification.request.content.userInfo
    // 알림 자체를 누르면 앱이 열리고 그 세션 대화를 띄운다(시험 알림에는 세션이 없어 앱만 열린다).
    if action == UNNotificationDefaultActionIdentifier {
      if let memberId = info["memberId"] as? String, !memberId.isEmpty {
        await MainActor.run { OpenRequest.shared.memberId = memberId }
      }
      return
    }
    guard action == PushConfig.allowAction || action == PushConfig.denyAction else { return }
    guard let memberId = info["memberId"] as? String, let requestId = info["requestId"] as? String else { return }
    await PermissionAnswer.send(allow: action == PushConfig.allowAction, memberId: memberId, requestId: requestId, userInfo: info)
  }
}

/// 알림을 눌러 열라고 한 세션. 3D 화면(WorldScreen)이 받아 그 세션 대화를 열고 비운다.
@MainActor
final class OpenRequest: ObservableObject {
  static let shared = OpenRequest()
  @Published var memberId: String?
}

/// 잠금 화면에서 누른 허용·거절을 맥에 보낸다.
enum PermissionAnswer {
  @MainActor
  static func send(allow: Bool, memberId: String, requestId: String, userInfo: [AnyHashable: Any]) async {
    // 앱이 뒤에서 깨어난 것이라 일을 마칠 때까지 잠깐 더 살려 둔다.
    let app = UIApplication.shared
    var bg = UIBackgroundTaskIdentifier.invalid
    bg = app.beginBackgroundTask(withName: "permission") {
      app.endBackgroundTask(bg)
      bg = .invalid
    }
    defer { if bg != .invalid { app.endBackgroundTask(bg) } }

    var msg: [String: Any] = ["type": "resolve_permission", "member_id": memberId, "request_id": requestId]
    if allow {
      msg["decision"] = "allow"
    } else {
      msg["decision"] = "deny"
      msg["message"] = "사용자가 거절했습니다"
    }
    var failure: String?
    // 알림에는 어느 맥이 보냈는지 실려 있지 않다. 기억한 맥 모두에 보낸다(요청 번호를 모르는 맥은 그냥 넘긴다).
    let servers = AppModel.savedServers()
    if servers.isEmpty {
      failure = "이 앱에 연결된 맥이 없어요"
    } else {
      let text = try? JSONSerialization.data(withJSONObject: msg)
      let problems = await withTaskGroup(of: String?.self) { group -> [String] in
        for server in servers {
          group.addTask {
            guard let text, let again = try? JSONSerialization.jsonObject(with: text) as? [String: Any] else { return "보낼 말을 만들지 못했어요" }
            do {
              // 이미 답이 났거나 데몬이 따로 답하지 않아도, 보내기만 됐으면 된 것으로 본다.
              _ = try await DaemonSocket.exchange(
                server: server, message: again, timeout: 4, acceptTimeout: true,
                until: { $0["type"] as? String == "permission_resolved" && $0["request_id"] as? String == requestId })
              return nil
            } catch {
              return error.localizedDescription
            }
          }
        }
        var out: [String] = []
        for await problem in group { if let problem { out.append(problem) } }
        return out
      }
      // 한 대에라도 보냈으면 된 것으로 본다.
      if problems.count == servers.count { failure = problems.first }
    }
    guard let failure else { return }
    NSLog("고담비 승인 답 실패: %@", failure)
    let content = UNMutableNotificationContent()
    content.title = allow ? "허용을 보내지 못했어요" : "거절을 보내지 못했어요"
    content.body = "맥에 연결하지 못했어요. 앱을 열어 답해 주세요. 아이폰의 Tailscale이 켜져 있는지도 확인해 주세요."
    content.userInfo = userInfo
    content.sound = .default
    let request = UNNotificationRequest(identifier: "answer-failed-\(requestId)", content: content, trigger: nil)
    try? await UNUserNotificationCenter.current().add(request)
  }
}

/// 맥과 이으면 알림 등록을 한다.
@MainActor
final class PushRegistrar {
  static let shared = PushRegistrar()

  private var server: URL?
  private var busy = false

  // v2: App Attest 로 받은 표. 옛(v1, 확인 없이 받은) 표는 쓰지 않고 새로 받아 맥에 다시 등록한다.
  private static func ticketKey(_ token: String) -> String { "push.ticket.v2.\(PushConfig.apnsEnv).\(token)" }
  private static let registeredKey = "push.registered.v3"

  /// 맥과 이었을 때 부른다. 알림 허락을 받고 토큰을 청한다(토큰은 AppDelegate 로 온다).
  func start(server: URL) async {
    self.server = server
    guard PushConfig.relay != nil else { return }
    let center = UNUserNotificationCenter.current()
    let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    guard granted else { return }
    UIApplication.shared.registerForRemoteNotifications()
  }

  func gotToken(_ token: String) async {
    guard let server, let relay = PushConfig.relay, !busy else { return }
    // 맥마다 따로 적어 둔다(여러 맥을 오가도 한 번씩만 등록한다).
    let mark = "\(server.absoluteString)|\(PushConfig.apnsEnv)|\(token)"
    var marks = UserDefaults.standard.stringArray(forKey: Self.registeredKey) ?? []
    if marks.contains(mark) { return }
    busy = true
    defer { busy = false }
    do {
      let ticket = try await ticket(for: token, relay: relay)
      let msg: [String: Any] = ["type": "register_push_device", "name": UIDevice.current.name, "ticket": ticket]
      _ = try await DaemonSocket.exchange(server: server, message: msg, timeout: 10, acceptTimeout: false) {
        $0["type"] as? String == "push_registered"
      }
      marks.removeAll { $0.hasPrefix("\(server.absoluteString)|") }
      marks.append(mark)
      UserDefaults.standard.set(marks, forKey: Self.registeredKey)
    } catch {
      NSLog("고담비 알림 등록 실패: %@", error.localizedDescription)
    }
  }

  private func ticket(for token: String, relay: URL) async throws -> String {
    if let saved = UserDefaults.standard.string(forKey: Self.ticketKey(token)) { return saved }
    var body: [String: Any] = ["token": token, "env": PushConfig.apnsEnv]
    // 시뮬레이터처럼 App Attest 가 없는 곳은 보증서 없이 청한다(중계기가 개발 모드일 때만 표를 준다).
    if DCAppAttestService.shared.isSupported {
      let challenge = try await challenge(relay: relay)
      let service = DCAppAttestService.shared
      let keyId = try await service.generateKey()
      // 보증서를 이 도전값·기기 토큰·알림 길에 묶는다. 중계기가 똑같이 만들어 본다(attest.js clientDataHash).
      let hash = Data(SHA256.hash(data: Data("\(challenge)|\(token)|\(PushConfig.apnsEnv)".utf8)))
      let attestation = try await service.attestKey(keyId, clientDataHash: hash)
      body["challenge"] = challenge
      body["keyId"] = keyId
      body["attestation"] = attestation.base64EncodedString()
    }
    let (status, reply) = try await post(relay.appendingPathComponent("v1/ticket"), body)
    guard status == 200, let ticket = reply["ticket"] as? String else {
      throw PushError.relay(status, reply["reason"] as? String ?? reply["error"] as? String)
    }
    UserDefaults.standard.set(ticket, forKey: Self.ticketKey(token))
    return ticket
  }

  private func challenge(relay: URL) async throws -> String {
    let (status, reply) = try await post(relay.appendingPathComponent("v1/challenge"), [:])
    guard status == 200, let challenge = reply["challenge"] as? String else { throw PushError.relay(status, reply["error"] as? String) }
    return challenge
  }

  private func post(_ url: URL, _ body: [String: Any]) async throws -> (Int, [String: Any]) {
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    request.timeoutInterval = 15
    let (data, response) = try await URLSession.shared.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    return (status, (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:])
  }
}

enum PushError: LocalizedError {
  case relay(Int, String?)
  case daemon(String)
  case timeout

  var errorDescription: String? {
    switch self {
    case .relay(let status, let why): return "알림 서버가 표를 주지 않았어요(\(status)\(why.map { " \($0)" } ?? ""))"
    case .daemon(let message): return message
    case .timeout: return "맥이 응답하지 않았어요"
    }
  }
}

/// 맥 데몬 WebSocket 에 잠깐 붙어 메시지 하나를 보내고 원하는 답을 기다린다.
/// 출처는 앱 화면과 같은 godambi://app 이다(데몬이 이 출처만 앱으로 받는다).
enum DaemonSocket {
  static func exchange(
    server: URL, message: [String: Any], timeout: TimeInterval, acceptTimeout: Bool,
    until wanted: @escaping @Sendable ([String: Any]) -> Bool
  ) async throws -> [String: Any]? {
    var request = URLRequest(url: URL(string: Pairing.socket(for: server))!)
    request.setValue("godambi://app", forHTTPHeaderField: "Origin")  // AppSchemeHandler.origin 과 같다
    request.timeoutInterval = timeout
    let task = URLSession.shared.webSocketTask(with: request)
    task.resume()
    defer { task.cancel(with: .normalClosure, reason: nil) }

    let text = String(decoding: try JSONSerialization.data(withJSONObject: message), as: UTF8.self)
    try await task.send(.string(text))

    return try await withThrowingTaskGroup(of: [String: Any]?.self) { group in
      group.addTask {
        while true {
          let frame = try await task.receive()
          let data: Data
          switch frame {
          case .string(let s): data = Data(s.utf8)
          case .data(let d): data = d
          @unknown default: continue
          }
          guard let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
          if msg["type"] as? String == "error" { throw PushError.daemon(msg["message"] as? String ?? "맥이 거절했어요") }
          if wanted(msg) { return msg }
        }
      }
      group.addTask {
        try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
        // receive() 는 작업 취소를 듣지 않는다. 소켓을 닫아야 받는 쪽이 끝나고 그룹이 빠져나온다.
        task.cancel(with: .normalClosure, reason: nil)
        if acceptTimeout { return nil }
        throw PushError.timeout
      }
      let first = try await group.next() ?? nil
      group.cancelAll()
      return first
    }
  }
}
