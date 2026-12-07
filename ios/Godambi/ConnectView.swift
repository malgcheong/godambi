// 처음 화면: 맥과 잇거나(QR·주소), 맥 없이 둘러본다.
// 이미 붙어 있는 채로 PC 를 더할 때도 이 화면을 위에 띄운다(canClose: 닫기 단추가 생긴다).

import AVFoundation
import SwiftUI

struct ConnectView: View {
  @EnvironmentObject private var model: AppModel
  /// 다른 화면 위에 띄운 것인가(닫으면 하던 화면으로 돌아간다).
  var canClose = false
  @State private var scanning = false
  @State private var typing = false
  @State private var address = ""
  @State private var problem: String?

  private let yellow = Color(red: 0.992, green: 0.808, blue: 0.078)
  private let ink = Color(red: 0.16, green: 0.12, blue: 0.10)

  var body: some View {
    ZStack {
      yellow.ignoresSafeArea()
      VStack(spacing: 20) {
        Spacer()
        Image("Mascot")
          .resizable()
          .scaledToFit()
          .frame(width: 148, height: 148)
          .clipShape(RoundedRectangle(cornerRadius: 34, style: .continuous))
          .shadow(color: ink.opacity(0.18), radius: 10, y: 6)
        VStack(spacing: 8) {
          Text("고담비").font(.system(size: 40, weight: .heavy, design: .rounded))
          Text("맥에서 일하는 AI 세션들을\n아이폰에서 보고 관리해요")
            .font(.headline)
            .multilineTextAlignment(.center)
            .opacity(0.8)
        }
        .foregroundStyle(ink)
        Spacer()

        VStack(spacing: 12) {
          Button {
            problem = nil
            scanning = true
          } label: {
            Label("QR로 맥과 연결", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
          }
          .buttonStyle(Chunky(fill: ink, text: .white))

          Button {
            problem = nil
            typing = true
          } label: {
            Label("주소 직접 입력", systemImage: "keyboard").frame(maxWidth: .infinity)
          }
          .buttonStyle(Chunky(fill: .white, text: ink))

          Button {
            model.startDemo()
          } label: {
            Label("맥 없이 둘러보기", systemImage: "sparkles").frame(maxWidth: .infinity)
          }
          .buttonStyle(Chunky(fill: .white.opacity(0.55), text: ink))

          if let problem {
            Text(problem).font(.footnote.weight(.semibold)).foregroundStyle(.red)
          }
          Text("맥의 고담비 → 설정 → 원격 접속에서 QR을 열어 주세요.\n아이폰에 Tailscale이 켜져 있어야 맥에 연결돼요.")
            .font(.footnote)
            .multilineTextAlignment(.center)
            .foregroundStyle(ink.opacity(0.7))
            .padding(.top, 4)
        }
        .padding(.horizontal, 28)
        .padding(.bottom, 24)
      }
    }
    .overlay(alignment: .topTrailing) {
      if canClose {
        Button {
          model.adding = false
        } label: {
          Image(systemName: "xmark").font(.headline.weight(.bold)).foregroundStyle(ink).padding(12)
            .background(.white.opacity(0.6), in: Circle())
        }
        .accessibilityLabel("닫기")
        .padding(.trailing, 20)
        .padding(.top, 8)
      }
    }
    .sheet(isPresented: $scanning) {
      ScannerSheet { text in
        scanning = false
        use(text)
      }
    }
    .alert("맥 주소", isPresented: $typing) {
      TextField("macmini.이름.ts.net:9444", text: $address)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .keyboardType(.URL)
      Button("연결") { use(address) }
      Button("취소", role: .cancel) {}
    } message: {
      Text("맥의 고담비 원격 접속 주소를 입력해 주세요.")
    }
  }

  private func use(_ text: String) {
    if let server = Pairing.server(from: text) {
      model.connect(server)
    } else {
      problem = "고담비 주소가 아니에요. 다시 확인해 주세요."
    }
  }
}

/// 두툼한 테두리 단추(웹 화면의 단추 모양과 맞춘다).
struct Chunky: ButtonStyle {
  let fill: Color
  let text: Color

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.headline)
      .padding(.vertical, 16)
      .foregroundStyle(text)
      .background(fill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .stroke(Color(red: 0.16, green: 0.12, blue: 0.10), lineWidth: 2)
      )
      .offset(y: configuration.isPressed ? 2 : 0)
  }
}

// MARK: - QR 찍기

struct ScannerSheet: View {
  let found: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var denied = false

  var body: some View {
    NavigationStack {
      ZStack {
        Color.black.ignoresSafeArea()
        if denied || AVCaptureDevice.default(for: .video) == nil {
          Text(denied ? "카메라를 쓸 수 없어요.\n설정 → 고담비 → 카메라를 켜 주세요." : "이 기기에는 카메라가 없어요.\n주소를 직접 입력해 주세요.")
            .multilineTextAlignment(.center)
            .foregroundStyle(.white)
            .padding()
        } else {
          QRScanner(found: found)
            .ignoresSafeArea()
          RoundedRectangle(cornerRadius: 24).stroke(.white, lineWidth: 3).frame(width: 240, height: 240)
        }
      }
      .navigationTitle("맥의 QR 스캔")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { dismiss() } } }
    }
    .task {
      switch AVCaptureDevice.authorizationStatus(for: .video) {
      case .notDetermined: denied = !(await AVCaptureDevice.requestAccess(for: .video))
      case .denied, .restricted: denied = true
      default: break
      }
    }
  }
}

struct QRScanner: UIViewControllerRepresentable {
  let found: (String) -> Void

  func makeUIViewController(context: Context) -> ScannerController {
    let controller = ScannerController()
    controller.found = found
    return controller
  }

  func updateUIViewController(_ controller: ScannerController, context: Context) {}
}

final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  var found: ((String) -> Void)?
  private let session = AVCaptureSession()
  private var preview: AVCaptureVideoPreviewLayer?
  private var done = false

  override func viewDidLoad() {
    super.viewDidLoad()
    guard let camera = AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
    else { return }
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    guard session.canAddOutput(output) else { return }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr]
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    view.layer.addSublayer(layer)
    preview = layer
    DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    if session.isRunning { DispatchQueue.global(qos: .userInitiated).async { self.session.stopRunning() } }
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection
  ) {
    guard !done, let code = objects.compactMap({ $0 as? AVMetadataMachineReadableCodeObject }).first?.stringValue
    else { return }
    done = true
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    found?(code)
  }
}
