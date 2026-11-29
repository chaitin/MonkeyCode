//
//  MonkeyQrScanner.swift
//
//  [INPUT]: 依赖 AVFoundation / Vision 相机识别与 Core Image 静态二维码识别。
//  [OUTPUT]: scan() 打开相机识别；decodeImage() 在后台解析图片，均回传原始字符串。
//  [POS]: 扫码配对的 iOS 实现；界面由原生绘制，JS 只拿字符串。
//  [PROTOCOL]:
//    1. 不用 AVCaptureMetadataOutput 而用 Vision：前者对低对比度、
//       倾斜与屏幕反光的二维码识别率明显更差，而配对二维码就显示在屏幕上。
//    2. 取景框只在安全区内完整可见；预览层铺满整屏，避免出现黑边。
//    3. 授权后等待前台窗口激活再展示；相机配置在展示完成后于后台队列执行。
//    4. 权限被拒时 reject 的 code 必须是 `camera_denied`：
//       JS 侧据此提示改用系统相机或粘贴链接，而不是当成扫码失败。
//

import AVFoundation
import CoreImage
import React
import UIKit
import Vision

@objc(MonkeyQrScanner)
final class MonkeyQrScanner: NSObject {
  /// Static image decoding has no camera UI or authorization dependency.
  @objc func decodeImage(_ base64: String,
                         resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .utility).async {
      guard let data = Data(base64Encoded: base64) else {
        reject("decode_failed", "无法读取二维码图片", nil)
        return
      }
      guard let image = CIImage(data: data),
            let detector = CIDetector(
              ofType: CIDetectorTypeQRCode,
              context: CIContext(options: [.useSoftwareRenderer: true]),
              options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]
            ) else {
        reject("decode_failed", "无法读取二维码图片", nil)
        return
      }
      // A downloaded, flat QR image does not need Vision's device inference plan.
      // Core Image's software detector also works in iOS Simulator.
      let value = detector.features(in: image)
        .compactMap { ($0 as? CIQRCodeFeature)?.messageString }.first
      if let value { resolve(value) } else { resolve(NSNull()) }
    }
  }

  private var controller: ScannerViewController?
  private var resolve: RCTPromiseResolveBlock?
  private var reject: RCTPromiseRejectBlock?
  private var authorization: QrAuthorizationFlow?
  private var activationObservers: [NSObjectProtocol] = []
  private var finishing = false

  @objc func scan(_ resolve: @escaping RCTPromiseResolveBlock,
                  reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      // Reserve the request before permission UI, rather than only after presentation.
      guard self.resolve == nil else {
        reject("scan_busy", "已有扫码在进行", nil)
        return
      }
      self.resolve = resolve
      self.reject = reject
      let flow = QrAuthorizationFlow(
        permission: {
          switch AVCaptureDevice.authorizationStatus(for: .video) {
          case .authorized: return .authorized
          case .notDetermined: return .notDetermined
          default: return .denied
          }
        },
        request: { completion in
          AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async { completion(granted) }
          }
        },
        canPresent: { UIApplication.shared.applicationState == .active },
        present: { [weak self] in self?.present() },
        deny: { [weak self] in self?.finish(value: nil, error: "camera_denied") }
      )
      self.authorization = flow
      // A system permission alert can keep the app inactive until it closes.
      self.activationObservers = [
        UIApplication.didBecomeActiveNotification,
        UIScene.didActivateNotification,
        UIWindow.didBecomeKeyNotification,
      ].map { name in
        NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) {
          [weak self] _ in self?.authorization?.resume()
        }
      }
      flow.start()
    }
  }

  private func stopWaitingForActivation() {
    activationObservers.forEach { NotificationCenter.default.removeObserver($0) }
    activationObservers.removeAll()
    authorization?.cancel()
    authorization = nil
  }

  private func present() {
    stopWaitingForActivation()
    let scanner = ScannerViewController()
    scanner.onResult = { [weak self] value in self?.finish(value: value, error: nil) }
    scanner.onCancel = { [weak self] in self?.finish(value: nil, error: nil) }
    scanner.onFailure = { [weak self] message in self?.finish(value: nil, error: message) }
    controller = scanner
    scanner.modalPresentationStyle = .fullScreen

    // Bound only the handoff from the guide to the scanner. Reading a QR code
    // and answering the system permission prompt can take as long as needed.
    let timeout = DispatchWorkItem { [weak self, weak scanner] in
      guard let scanner, self?.controller === scanner else { return }
      self?.finish(value: nil, error: "unavailable")
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: timeout)
    presentAfterGuideDismissal(scanner, timeout: timeout)
  }

  private func presentAfterGuideDismissal(_ scanner: ScannerViewController, timeout: DispatchWorkItem) {
    guard controller === scanner, !finishing, scanner.presentingViewController == nil else { return }
    let retry = { [weak self, weak scanner] in
      guard let self, let scanner else { return }
      self.presentAfterGuideDismissal(scanner, timeout: timeout)
    }
    let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive }
      .compactMap { $0.keyWindow }.first
    let root = window?.rootViewController

    // RN can unmount the guide while its native form sheet still owns the
    // presentation. Re-read the hierarchy after UIKit finishes the transition.
    let sheet = root?.presentedViewController
    if let transition = sheet?.transitionCoordinator ?? root?.transitionCoordinator,
       transition.animate(alongsideTransition: nil, completion: { _ in DispatchQueue.main.async(execute: retry) }) {
      return
    }
    guard let window, let root, sheet == nil, root.transitionCoordinator == nil,
          root.viewIfLoaded?.window === window else {
      // A window may still be activating or a dismissal queued without a coordinator.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: retry)
      return
    }
    root.present(scanner, animated: !UIAccessibility.isReduceMotionEnabled) { timeout.cancel() }
  }

  private func finish(value: String?, error: String?) {
    guard resolve != nil, !finishing else { return }
    finishing = true
    stopWaitingForActivation()
    let done = resolve
    let failed = reject
    let complete = {
      self.controller = nil
      self.resolve = nil
      self.reject = nil
      self.finishing = false
      if let error {
        failed?(error, error == "camera_denied" ? "没有相机权限" : "暂时无法打开相机", nil)
      } else {
        done?(value)
      }
    }
    guard let scanner = controller else { complete(); return }
    scanner.onResult = nil
    scanner.onCancel = nil
    scanner.onFailure = nil
    guard scanner.presentingViewController != nil else { complete(); return }
    scanner.dismiss(animated: !UIAccessibility.isReduceMotionEnabled, completion: complete)
  }

  deinit { activationObservers.forEach { NotificationCenter.default.removeObserver($0) } }
}

/// 全屏扫码页：铺满的相机预览 + 中央取景框 + 取消按钮。
private final class ScannerViewController: UIViewController, AVCaptureVideoDataOutputSampleBufferDelegate {
  var onResult: ((String) -> Void)?
  var onCancel: (() -> Void)?
  var onFailure: ((String) -> Void)?

  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "monkeyai.qr.scan")
  private var preview: AVCaptureVideoPreviewLayer?
  private var handled = false
  private var configured = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    layer.frame = view.bounds
    view.layer.addSublayer(layer)
    preview = layer
    addOverlay()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    // Configure after presentation so a camera failure can dismiss a real page.
    queue.async { [weak self] in
      guard let self else { return }
      if !self.configured { self.configured = self.configure() }
      if self.configured { self.session.startRunning() }
      else {
        DispatchQueue.main.async { [weak self] in self?.onFailure?("camera_failed") }
      }
    }
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    queue.async { [weak self] in
      guard let self, self.session.isRunning else { return }
      self.session.stopRunning()
    }
  }

  private func configure() -> Bool {
    guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
          let input = try? AVCaptureDeviceInput(device: device),
          session.canAddInput(input) else {
      return false
    }
    session.beginConfiguration()
    defer { session.commitConfiguration() }
    session.addInput(input)

    let output = AVCaptureVideoDataOutput()
    output.alwaysDiscardsLateVideoFrames = true
    output.setSampleBufferDelegate(self, queue: queue)
    guard session.canAddOutput(output) else { return false }
    session.addOutput(output)
    return true
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
  }

  private func addOverlay() {
    let cancel = UIButton(type: .system)
    cancel.setTitle("取消", for: .normal)
    cancel.setTitleColor(.white, for: .normal)
    cancel.titleLabel?.font = .preferredFont(forTextStyle: .body)
    cancel.titleLabel?.adjustsFontForContentSizeCategory = true
    cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    cancel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(cancel)
    NSLayoutConstraint.activate([
      cancel.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
      cancel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
    ])

    let hint = UILabel()
    hint.text = "扫描电脑上的配对二维码"
    hint.textColor = .white
    hint.font = .preferredFont(forTextStyle: .subheadline)
    hint.adjustsFontForContentSizeCategory = true
    hint.numberOfLines = 0
    hint.textAlignment = .center
    hint.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(hint)
    NSLayoutConstraint.activate([
      hint.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
      hint.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
      hint.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -32),
    ])
  }

  @objc private func cancelTapped() {
    onCancel?()
  }

  func captureOutput(_ output: AVCaptureOutput,
                     didOutput sampleBuffer: CMSampleBuffer,
                     from connection: AVCaptureConnection) {
    guard !handled, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let request = VNDetectBarcodesRequest()
    request.symbologies = [.qr]
    let handler = VNImageRequestHandler(cvPixelBuffer: buffer, orientation: .right, options: [:])
    guard (try? handler.perform([request])) != nil,
          let observation = request.results?.first as? VNBarcodeObservation,
          let value = observation.payloadStringValue else {
      return
    }
    handled = true
    DispatchQueue.main.async { [weak self] in
      self?.onResult?(value)
    }
  }
}
