// QR·직접 넣은 글에서 맥 고담비 주소를 읽는다.
//
// 받는 꼴:
//   godambi://pair?url=https%3A%2F%2Fmacmini.tailnet.ts.net%3A9444   맥 설정창의 QR
//   https://macmini.tailnet.ts.net:9444                              주소 그대로
//   macmini.tailnet.ts.net:9444                                      https 를 빼고 넣은 주소
// 결과는 scheme·host·port 만 남긴 주소다(경로·질의는 버린다).

import Foundation

enum Pairing {
  static func server(from text: String) -> URL? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if let url = URL(string: trimmed), url.scheme == "godambi" {
      guard url.host == "pair",
        let inner = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
          .first(where: { $0.name == "url" })?.value
      else { return nil }
      return base(of: inner)
    }
    return base(of: trimmed.contains("://") ? trimmed : "https://\(trimmed)")
  }

  private static func base(of text: String) -> URL? {
    guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(),
      scheme == "https" || scheme == "http", let host = parts.host, !host.isEmpty
    else { return nil }
    var out = URLComponents()
    out.scheme = scheme
    out.host = host
    out.port = parts.port
    return out.url
  }

  /// 데몬 WebSocket 주소: https → wss, http → ws.
  static func socket(for server: URL) -> String {
    var parts = URLComponents(url: server, resolvingAgainstBaseURL: false)!
    parts.scheme = parts.scheme == "http" ? "ws" : "wss"
    parts.path = "/"
    return parts.url!.absoluteString
  }

  /// 화면에 보일 짧은 이름: 첫 마디(기기 이름).
  static func shortName(_ server: URL) -> String {
    guard let host = server.host else { return server.absoluteString }
    // 숫자 주소(127.0.0.1 등)는 자르면 뜻이 없다. 포트까지 그대로.
    if host.allSatisfy({ $0.isNumber || $0 == "." || $0 == ":" }) {
      return server.port.map { "\(host):\($0)" } ?? host
    }
    return host.split(separator: ".").first.map(String.init) ?? host
  }
}
