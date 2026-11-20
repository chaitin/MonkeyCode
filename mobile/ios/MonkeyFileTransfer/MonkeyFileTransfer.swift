//
//  MonkeyFileTransfer.swift
//
//  [INPUT]: 依赖 Foundation / CryptoKit / UIKit 与 React 的 RCTEventEmitter。
//  [OUTPUT]: TurboModule `MonkeyFileTransfer` 的 pick / digest / upload 三个方法与
//            `MonkeyFileUploadProgress` 进度事件，形状与 Android / 鸿蒙两侧一致。
//  [POS]: iOS 端附件链路的原生边界；src/native/file-transfer.ts 只认这个名字。
//  [PROTOCOL]:
//    1. 选择器用 `UIDocumentPickerViewController(forOpeningContentTypes:asCopy:)`，
//       并且 **asCopy 必须为 true**。false 时拿到的是沙盒外的 security-scoped URL，
//       要成对调用 startAccessing/stopAccessing；而我们的流程是
//       「选完 → 用户打字 → 几分钟后才发送」，作用域没法可靠地跨这么久。
//       true 时系统把文件复制进本应用沙盒，整个流程都能直接读。
//       代价是多占一份磁盘，系统在清理 temp 时会回收。
//    2. 摘要必须流式：附件上限 64 MiB，整块读进来会直接 OOM。
//    3. 上传按服务端回读的 Upload-Offset 推进，本地计数只作兜底。
//    4. 进度事件名与字段要和 JS 侧逐字一致：`MonkeyFileUploadProgress`
//       { uploadId, sent, total }。RCTEventEmitter 的 observation 默认关闭
//       （`_observationDisabled = YES`），所以 JS 用 DeviceEventEmitter 监听
//       也能收到，不需要走 startObserving。
//    5. 选图片用 PHPickerViewController，不用 UIDocumentPicker：后者只覆盖
//       Files app，进不了相册。PHPicker 跑在独立进程，**不需要
//       NSPhotoLibraryUsageDescription**，用户选完只交出选中的那一份。
//       拿到 Data 后自己写进 Documents/avatars/ —— 头像要长期显示，
//       不能依赖相册里那张图还在，也不能依赖临时授权。
//

import CryptoKit
import Foundation
import React
import UIKit
// `.item` / `.image` 是 UTType 的静态属性；两个 picker 的参数类型都是 [UTType]。
import UniformTypeIdentifiers
// PHPickerViewController：选相册照片必须用它，UIDocumentPicker 进不了相册。
import PhotosUI

/// 与 Android 侧 FileTransferModule.kt / 鸿蒙侧的常量对齐。
private let maxFileBytes: Int64 = 64 * 1024 * 1024
private let maxChunkBytes = 1024 * 1024
private let defaultChunkBytes = 512 * 1024
/// 摘要分块比上传块小，降低峰值内存。
private let digestChunkBytes = 256 * 1024
private let ioTimeout: TimeInterval = 60

/// 进度事件名；与 JS 侧 DeviceEventEmitter 的监听名一致。
private let progressEvent = "MonkeyFileUploadProgress"

/// 一次失败的透传：code 要与 src/lib/error-text.ts 的 upload_* 码表对得上。
private struct TransferFailure: Error {
  let code: String
  let message: String
  let underlying: Error?

  init(_ code: String, _ message: String, _ underlying: Error? = nil) {
    self.code = code
    self.message = message
    self.underlying = underlying
  }
}

@objc(MonkeyFileTransfer)
final class MonkeyFileTransfer: RCTEventEmitter {
  /// 选文件是异步的：delegate 回来时要拿到当初那组 resolve/reject。
  private var pendingResolve: RCTPromiseResolveBlock?
  private var pendingReject: RCTPromiseRejectBlock?
  private var selectedFolder: ((URL?) -> Void)?
  private weak var folderPicker: UIDocumentPickerViewController?
  private var openController: UIDocumentInteractionController?

  @objc(downloadDocument:url:transferId:resolve:reject:)
  func downloadDocument(_ name: String, url: String, transferId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), let source = URL(string: url), ["https", "http"].contains(source.scheme ?? "") else { reject("invalid_file", "文件无效", nil); return }
    let emit: (String, Int64, Int64) -> Void = { phase, received, total in
      self.sendEvent(withName: "MonkeyDocumentProgress", body: ["id":transferId, "received":received, "total":total, "phase":phase] as [String:Any])
    }
    emit("download", 0, -1)
    let delegate = WorkspaceDownloadDelegate(progress: { emit("download", $0, $1) }) { tmp, error in
      let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      do {
        if let error { throw error }; guard let tmp else { throw URLError(.badServerResponse) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        let local = dir.appendingPathComponent(name)
        try FileManager.default.moveItem(at: tmp, to: local)
        let size = try local.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        emit("saving", Int64(size), Int64(size))
        DispatchQueue.main.async {
          func presentPicker() {
            guard self.selectedFolder == nil, let host = Self.topViewController() else { try? FileManager.default.removeItem(at: dir); reject("busy", "无法打开文件选择器", nil); return }
            let picker = UIDocumentPickerViewController(forExporting: [local], asCopy: true)
            // 默认呈现方式本身也是 sheet；它盖在下载弹层上时 UIKit 会把下层
            // 当作 stack 里的次级卡片并改掉圆角。全屏呈现不参与 sheet 堆叠，
            // 关闭选择器后下载弹层的圆角保持不变。
            picker.modalPresentationStyle = .fullScreen
            self.folderPicker = picker
            self.selectedFolder = { target in
              // 导出地址不保证可再次读取；用已下载的本地副本交给系统分享或打开。
              if let target { resolve(["uri":local.absoluteString,"path":target.path]) }
              else { try? FileManager.default.removeItem(at: dir); resolve(nil) }
            }
            picker.delegate = self; host.present(picker, animated: true)
          }
          if let transition = Self.topViewController()?.transitionCoordinator, transition.animate(alongsideTransition: nil, completion: { _ in presentPicker() }) { return }
          presentPicker()
        }
      } catch { try? FileManager.default.removeItem(at: dir); reject("save_failed", error.localizedDescription, error) }
    }
    let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
    session.downloadTask(with: source).resume(); session.finishTasksAndInvalidate()
  }

  @objc(documentAction:share:resolve:reject:)
  func documentAction(_ uri: String, share: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let file = URL(string: uri), file.isFileURL, let host = Self.topViewController() else { reject("unavailable", "文件不可用", nil); return }
      if share {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = host.view; sheet.popoverPresentationController?.sourceRect = host.view.bounds
        host.present(sheet, animated: true) { resolve(nil) }
      } else {
        let controller = UIDocumentInteractionController(url: file); self.openController = controller
        if controller.presentOpenInMenu(from: host.view.bounds, in: host.view, animated: true) { resolve(nil) } else { reject("unavailable", "没有可打开此文件的应用", nil) }
      }
    }
  }

  override func supportedEvents() -> [String]! {
    [progressEvent, "MonkeyDocumentProgress"]
  }

  // iOS may relocate the data container on an app update. Persisted image
  // references must resolve against this launch's Documents directory.
  override func constantsToExport() -> [AnyHashable: Any]! {
    ["documentsDirectory": FileManager.default.urls(
      for: .documentDirectory, in: .userDomainMask
    ).first!.absoluteString]
  }

  // MARK: - 选择文件

  /// 打开系统文件选择器；用户取消时 resolve(nil)。
  @objc(pick:reject:)
  func pick(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    if pendingResolve != nil {
      reject("upload_busy", "已有文件选择器在打开", nil)
      return
    }
    pendingResolve = resolve
    pendingReject = reject

    // 弹窗必须在主线程；本方法跑在模块的串行队列上。
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      guard let host = Self.topViewController() else {
        self.finishPick(url: nil, code: "uploads_unavailable", message: "当前没有可用的界面")
        return
      }
      // asCopy: true 把文件复制进本应用沙盒，见文件头的约定 1
      let picker = UIDocumentPickerViewController(
        forOpeningContentTypes: [.item],
        asCopy: true
      )
      picker.delegate = self
      picker.allowsMultipleSelection = false
      host.present(picker, animated: true)
    }
  }

  /// 打开相册选一张图片，复制到 Documents/avatars/ 后返回 file:// 路径。
  @objc(pickImage:reject:)
  func pickImage(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    if pendingResolve != nil {
      reject("upload_busy", "已有选择器在打开", nil)
      return
    }
    pendingResolve = resolve
    pendingReject = reject

    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      guard let host = Self.topViewController() else {
        self.finishPick(url: nil, code: "uploads_unavailable", message: "当前没有可用的界面")
        return
      }
      var configuration = PHPickerConfiguration()
      configuration.filter = .images
      configuration.selectionLimit = 1
      let picker = PHPickerViewController(configuration: configuration)
      picker.delegate = self
      host.present(picker, animated: true)
    }
  }

  /// 取最上层的 ViewController；RN 的根视图上可能已经压了别的模态。
  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
    let window = scenes
      .flatMap { $0.windows }
      .first { $0.isKeyWindow } ?? scenes.first?.windows.first
    var controller = window?.rootViewController
    while let presented = controller?.presentedViewController {
      controller = presented
    }
    return controller
  }

  /// 收尾：先清掉待决回调再回给 JS，避免二次 resolve。
  private func finishPick(
    url: URL?,
    code: String? = nil,
    message: String? = nil,
    error: Error? = nil
  ) {
    let resolve = pendingResolve
    let reject = pendingReject
    pendingResolve = nil
    pendingReject = nil

    if let code {
      reject?(code, message ?? code, error)
      return
    }
    guard let resolve else { return }
    guard let url else {
      resolve(nil)
      return
    }
    do {
      let values = try url.resourceValues(forKeys: [.fileSizeKey])
      resolve([
        "uri": url.absoluteString,
        "name": url.lastPathComponent,
        "size": Int64(values.fileSize ?? 0),
      ])
    } catch {
      reject?("upload_source_unavailable", "读不到这个文件", error)
    }
  }

  // MARK: - 摘要

  /// 流式 SHA-256，返回 64 位小写十六进制。
  @objc(digest:resolve:reject:)
  func digest(
    _ uri: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let url = Self.fileURL(from: uri) else {
      reject("upload_source_unavailable", "文件地址不合法", nil)
      return
    }
    do {
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }

      var hasher = SHA256()
      while let chunk = try handle.read(upToCount: digestChunkBytes), !chunk.isEmpty {
        hasher.update(data: chunk)
      }
      // UInt8 不是稳定的 CVarArg，先转 Int 再格式化
      resolve(hasher.finalize().map { String(format: "%02x", Int($0)) }.joined())
    } catch {
      reject("upload_source_unavailable", "文件摘要计算失败", error)
    }
  }

  // MARK: - 上传

  /// 从 offset 开始分块 PUT，直到 size。
  @objc(upload:resolve:reject:)
  func upload(
    _ options: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard
      let uri = options["uri"] as? String,
      let rawURL = options["url"] as? String,
      let token = options["token"] as? String,
      let sessionId = options["sessionId"] as? String,
      let uploadId = options["uploadId"] as? String,
      let requestURL = URL(string: rawURL)
    else {
      reject("invalid_upload_request", "缺少上传参数", nil)
      return
    }
    let size = (options["size"] as? NSNumber)?.int64Value ?? -1
    let startOffset = (options["offset"] as? NSNumber)?.int64Value ?? 0
    let chunkBytes = (options["chunkBytes"] as? NSNumber)?.intValue ?? defaultChunkBytes

    guard size >= 0, size <= maxFileBytes else {
      reject("invalid_upload_request", "文件大小不合法", nil)
      return
    }
    guard startOffset >= 0, startOffset <= size else {
      reject("invalid_upload_request", "偏移不合法", nil)
      return
    }
    guard chunkBytes >= 1, chunkBytes <= maxChunkBytes else {
      reject("invalid_upload_request", "分块大小不合法", nil)
      return
    }
    guard let fileURL = Self.fileURL(from: uri) else {
      reject("upload_source_unavailable", "文件地址不合法", nil)
      return
    }

    Task {
      do {
        let finalOffset = try await Self.runUpload(
          fileURL: fileURL,
          requestURL: requestURL,
          token: token,
          sessionId: sessionId,
          size: size,
          offset: startOffset,
          chunkBytes: chunkBytes,
          onProgress: { [weak self] sent, total in
            // 不能写成单表达式的 self?.sendEvent(...)：那会返回 Void?，
            // 与 (Int64, Int64) -> Void 对不上。
            guard let self else { return }
            self.sendEvent(
              withName: progressEvent,
              body: ["uploadId": uploadId, "sent": sent, "total": total]
            )
          }
        )
        resolve(["offset": finalOffset, "total": size])
      } catch let failure as TransferFailure {
        reject(failure.code, failure.message, failure.underlying)
      } catch {
        reject("upload_transfer_failed", "上传失败", error)
      }
    }
  }

  // MARK: - 分块上传

  /// 分块 PUT。
  ///
  /// 每块一个请求，带 Authorization / Upload-Session-ID / Upload-Offset；
  /// 服务端回 204，并用响应头 Upload-Offset 给出下一块起点。
  /// session 只建一次：按块建会把连接池和 TLS 握手全浪费掉。
  private static func runUpload(
    fileURL: URL,
    requestURL: URL,
    token: String,
    sessionId: String,
    size: Int64,
    offset startOffset: Int64,
    chunkBytes: Int,
    onProgress: @escaping (Int64, Int64) -> Void
  ) async throws -> Int64 {
    let handle = try FileHandle(forReadingFrom: fileURL)
    defer { try? handle.close() }
    try handle.seek(toOffset: UInt64(startOffset))

    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = ioTimeout
    configuration.timeoutIntervalForResource = ioTimeout
    let session = URLSession(
      configuration: configuration,
      delegate: MonkeyFileTransferTrustDelegate.shared,
      delegateQueue: nil
    )
    defer { session.finishTasksAndInvalidate() }

    var offset = startOffset
    onProgress(offset, size)

    while offset < size {
      let want = min(Int64(chunkBytes), size - offset)
      guard let chunk = try handle.read(upToCount: Int(want)), !chunk.isEmpty else {
        // 文件在上传途中被截断：说清原因，别退化成「上传中断」
        throw TransferFailure("upload_source_changed", "文件在读取过程中变短了")
      }
      let next = try await put(
        session: session,
        requestURL: requestURL,
        token: token,
        sessionId: sessionId,
        chunk: chunk,
        offset: offset
      )
      offset = next ?? offset + Int64(chunk.count)
      onProgress(offset, size)
    }
    return offset
  }

  /// 上传一块；返回服务端给出的下一块起点，没给返回 nil。
  private static func put(
    session: URLSession,
    requestURL: URL,
    token: String,
    sessionId: String,
    chunk: Data,
    offset: Int64
  ) async throws -> Int64? {
    var request = URLRequest(url: requestURL)
    request.httpMethod = "PUT"
    request.timeoutInterval = ioTimeout
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(sessionId, forHTTPHeaderField: "Upload-Session-ID")
    request.setValue(String(offset), forHTTPHeaderField: "Upload-Offset")
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")

    let (_, response) = try await session.upload(for: request, from: chunk)
    guard let http = response as? HTTPURLResponse else {
      throw TransferFailure("upload_transfer_failed", "上传没有拿到 HTTP 响应")
    }
    guard http.statusCode == 204 else {
      throw TransferFailure("upload_transfer_failed", "上传返回 HTTP \(http.statusCode)")
    }
    guard
      let raw = http.value(forHTTPHeaderField: "Upload-Offset"),
      let parsed = Int64(raw)
    else {
      return nil
    }
    return parsed
  }

  // MARK: - 工具

  /// JS 传的是 pick 返回的 file:// 绝对地址；也容忍裸路径。
  private static func fileURL(from uri: String) -> URL? {
    if let url = URL(string: uri), url.isFileURL {
      return url
    }
    if uri.hasPrefix("/") {
      return URL(fileURLWithPath: uri)
    }
    return nil
  }
}

// MARK: - UIDocumentPickerDelegate

private final class WorkspaceDownloadDelegate: NSObject, URLSessionDownloadDelegate {
  let progress: (Int64, Int64) -> Void
  var finish: ((URL?, Error?) -> Void)?
  private var last = Date.distantPast
  init(progress: @escaping (Int64, Int64) -> Void, finish: @escaping (URL?, Error?) -> Void) {
    self.progress = progress; self.finish = finish
  }
  /// 下载会话也要走与 ACP / HTTP 相同的产品 CA 判定，否则自签部署会在这里 -1202。
  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if MonkeyFileTransferTls.handle(challenge, completionHandler: completionHandler) { return }
    completionHandler(.performDefaultHandling, nil)
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    if Date().timeIntervalSince(last) >= 0.15 { last = Date(); progress(totalBytesWritten, totalBytesExpectedToWrite) }
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    if (downloadTask.response as? HTTPURLResponse)?.statusCode == 200 { finish?(location, nil) }
    else if let http = downloadTask.response as? HTTPURLResponse { finish?(nil, NSError(domain: "WorkspaceDownload", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "HTTP " + String(http.statusCode)])) }
    else { finish?(nil, URLError(.badServerResponse)) }; finish = nil
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let error { finish?(nil, error); finish = nil }
  }
}

/// 上传会话只需要证书挑战；保留成单例，URLSession 会强引用它直到 invalidate。
private final class MonkeyFileTransferTrustDelegate: NSObject, URLSessionDelegate {
  static let shared = MonkeyFileTransferTrustDelegate()

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if MonkeyFileTransferTls.handle(challenge, completionHandler: completionHandler) { return }
    completionHandler(.performDefaultHandling, nil)
  }
}

extension MonkeyFileTransfer: UIDocumentPickerDelegate {
  func documentPicker(
    _ controller: UIDocumentPickerViewController,
    didPickDocumentsAt urls: [URL]
  ) {
    if controller === folderPicker { let done = selectedFolder; selectedFolder = nil; done?(urls.first); return }
    finishPick(url: urls.first)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    if controller === folderPicker { let done = selectedFolder; selectedFolder = nil; done?(nil); return }
    finishPick(url: nil)
  }
}

// MARK: - PHPickerDelegate

extension MonkeyFileTransfer: PHPickerViewControllerDelegate {
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let provider = results.first?.itemProvider else {
      finishPick(url: nil)
      return
    }
    // loadDataRepresentation 而不是 loadObject(URL)：PHPicker 不给文件 URL，
    // 只给 item provider，要自己把数据读出来。
    guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else {
      finishPick(url: nil, code: "upload_source_unavailable", message: "选中的不是图片")
      return
    }
    provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) {
      [weak self] data, error in
      guard let self else { return }
      guard let data, !data.isEmpty else {
        self.finishPick(
          url: nil,
          code: "upload_source_unavailable",
          message: "读不到这张图片",
          error: error
        )
        return
      }
      do {
        // 头像要长期显示：写进 Documents/avatars/，不依赖相册里那张图还在
        let url = try Self.writeAvatar(data)
        self.finishPick(url: url)
      } catch {
        self.finishPick(
          url: nil,
          code: "upload_source_unavailable",
          message: "保存图片失败",
          error: error
        )
      }
    }
  }

  /// 把图片数据写进 Documents/avatars/<随机串>.jpg。
  ///
  /// 统一按 jpg 存：loadDataRepresentation 给的是原始数据，后缀不可靠；
  /// 头像只需要能显示，格式猜错最多 Decode 失败一次。
  private static func writeAvatar(_ data: Data) throws -> URL {
    let documents = try FileManager.default.url(
      for: .documentDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    let directory = documents.appendingPathComponent("avatars", isDirectory: true)
    try FileManager.default.createDirectory(
      at: directory,
      withIntermediateDirectories: true
    )
    let target = directory.appendingPathComponent("\(UUID().uuidString).jpg")
    try data.write(to: target, options: .atomic)
    return target
  }
}
