// `godambi://app/...` 주소를 내준다.
//
// - 앱에 넣은 3D 화면 파일(dist/)이면 그 파일을 내준다.
// - 없는 파일(`/room.json`, `/inbox/…`, `/report-files/…` 처럼 데몬이 내주는 것)은 짝지은 맥 데몬에서 대신 받아 넘긴다.
//   화면 입장에서는 같은 출처라 교차 출처 제한(CORS)을 겪지 않는다.
// - 둘러보기(데모)에는 데몬이 없으니 404.
//
// 화면이 데몬과 WebSocket 으로 붙을 때는 출처가 `godambi://app` 이다. 데몬은 이 출처를 받는다(web.rs APP_ORIGIN).

import Foundation
import UniformTypeIdentifiers
import WebKit

final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
  static let scheme = "godambi"
  static let origin = "godambi://app"

  private let root: URL
  private let daemon: URL?
  private let session: URLSession
  /// 아직 답하는 중인 요청. 멈춘(stop) 요청에 답하면 WebKit 이 앱을 죽이므로 꼭 확인한다.
  private var live: [ObjectIdentifier: URLSessionDataTask?] = [:]

  init(daemon: URL?) {
    root = Bundle.main.resourceURL!.appendingPathComponent("dist", isDirectory: true)
    self.daemon = daemon
    let config = URLSessionConfiguration.default
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.timeoutIntervalForRequest = 20
    session = URLSession(configuration: config)
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let id = ObjectIdentifier(task)
    live[id] = .some(nil)
    guard let url = task.request.url else {
      finish(task, status: 400, type: "text/plain", body: Data())
      return
    }
    var path = url.path
    if path.isEmpty || path == "/" { path = "/index.html" }

    if let file = bundled(path) {
      let data = (try? Data(contentsOf: file)) ?? Data()
      let head = task.request.httpMethod == "HEAD"
      finish(task, status: 200, type: mime(for: file), body: head ? Data() : data, length: data.count)
      return
    }
    guard let daemon else {
      finish(task, status: 404, type: "text/plain", body: Data("not found".utf8))
      return
    }
    proxy(task, to: daemon, path: path, query: url.query)
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    let id = ObjectIdentifier(task)
    if case .some(.some(let request)) = live[id] { request.cancel() }
    live[id] = nil
  }

  // MARK: -

  /// dist/ 안의 파일. `..` 로 밖으로 나가는 경로는 막는다.
  private func bundled(_ path: String) -> URL? {
    let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
    guard file.path.hasPrefix(root.standardizedFileURL.path + "/") else { return nil }
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
    return file
  }

  private func proxy(_ task: WKURLSchemeTask, to daemon: URL, path: String, query: String?) {
    var parts = URLComponents(url: daemon, resolvingAgainstBaseURL: false)!
    parts.percentEncodedPath = path
    parts.percentEncodedQuery = query
    guard let target = parts.url else {
      finish(task, status: 400, type: "text/plain", body: Data())
      return
    }
    var request = URLRequest(url: target)
    request.httpMethod = task.request.httpMethod ?? "GET"
    request.httpBody = task.request.httpBody
    for (key, value) in task.request.allHTTPHeaderFields ?? [:] where key.lowercased() == "content-type" {
      request.setValue(value, forHTTPHeaderField: key)
    }
    let id = ObjectIdentifier(task)
    let request_ = session.dataTask(with: request) { [weak self] data, response, error in
      DispatchQueue.main.async {
        guard let self, self.live[id] != nil else { return }
        if let http = response as? HTTPURLResponse {
          self.finish(
            task, status: http.statusCode,
            type: http.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream",
            body: data ?? Data())
        } else {
          let message = error?.localizedDescription ?? "맥에 연결하지 못했어요"
          self.finish(task, status: 502, type: "text/plain; charset=utf-8", body: Data(message.utf8))
        }
      }
    }
    live[id] = .some(request_)
    request_.resume()
  }

  private func finish(_ task: WKURLSchemeTask, status: Int, type: String, body: Data, length: Int? = nil) {
    let id = ObjectIdentifier(task)
    guard live[id] != nil else { return }
    live[id] = nil
    let headers = [
      "Content-Type": type,
      "Content-Length": String(length ?? body.count),
      "Cache-Control": "no-store",
    ]
    let response = HTTPURLResponse(url: task.request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    task.didReceive(response)
    if !body.isEmpty { task.didReceive(body) }
    task.didFinish()
  }

  private func mime(for file: URL) -> String {
    switch file.pathExtension.lowercased() {
    case "html": return "text/html; charset=utf-8"
    case "js", "mjs": return "text/javascript; charset=utf-8"
    case "css": return "text/css; charset=utf-8"
    case "json", "webmanifest": return "application/json"
    case "svg": return "image/svg+xml"
    case "glb": return "model/gltf-binary"
    case "wasm": return "application/wasm"
    default:
      return UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }
  }
}
