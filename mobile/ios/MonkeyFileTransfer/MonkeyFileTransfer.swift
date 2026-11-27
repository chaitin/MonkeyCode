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
/// 「打开」的缓存副本保留多久：够外部应用读完，又不至于长期堆积。
private let openedTTL: TimeInterval = 24 * 60 * 60
/// 等下载弹层上屏的轮询间隔与次数。
///
/// 弹层是原生 formSheet（RNSScreen）。小文件常在它的进场动画结束前就下完，
/// 此时从根 VC 去 present 会被 UIKit 丢掉——只打一行日志，既不抛错也不回调。
/// 0.1 秒一档、最多 1 秒，足够覆盖最慢的转场。
private let pickerSettleInterval: TimeInterval = 0.1
private let pickerSettleCount = 10
/// 保存选择器挂起超过这么久就当成残留，允许下一次下载重新弹。
///
/// 选择器在屏幕上时用户点不到下面的按钮，所以正常流程里不会走到这条。
private let pickerStaleAfter: TimeInterval = 3

/// 正在呈现的打开菜单控制器；必须强引用到菜单关闭为止，否则选完应用就释放。
private var openControllers: [UIDocumentInteractionController] = []

/// 文件名净化：名字会拼进缓存路径，分隔符与控制字符都要挡掉。
private func safeFileName(_ name: String) -> String {
  let cleaned = name
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "\\", with: "_")
    .replacingOccurrences(of: ":", with: "_")
  let trimmed = cleaned.prefix(120)
  return trimmed.isEmpty ? "file" : String(trimmed)
}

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
  /// 强引用到选择器关闭为止：present 之后到系统真正拉起选择器之间有一段延迟，
  /// 弱引用会在 delegate 回调前就被释放，残留状态也就无从判断。
  private var folderPicker: UIDocumentPickerViewController?
  /// 最近一次 present 选择器的时刻，用来判断残留状态。
  private var folderPickerPresentedAt: Date?
  private var openController: UIDocumentInteractionController?

  @objc(downloadDocument:url:transferId:authorization:resolve:reject:)
  func downloadDocument(_ name: String, url: String, transferId: String, authorization: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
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
          self.presentFolderPicker(local: local, directory: dir, resolve: resolve, reject: reject)
        }
      } catch { try? FileManager.default.removeItem(at: dir); reject("save_failed", error.localizedDescription, error) }
    }
    let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
    MonkeyFileTransfer.startDownload(session, source: source, authorization: authorization)
    session.finishTasksAndInvalidate()
  }

  // MARK: - 保存位置选择器

  /// 弹出系统保存位置选择器，用户选完目录后再回给 JS。
  ///
  /// 只弹一次，不做「没上屏就重试」。UIDocumentPickerViewController 是远程视图
  /// 控制器：present 之后要等 DocumentManagerUICore 拉起，这段 delayed
  /// presentation 期间 presentingViewController 和 viewIfLoaded?.window 都还是
  /// nil。拿它们判断「没弹出来」会把一次正常的呈现误判成失败，每档重试都再压
  /// 一个 picker，用户看到好几层选择器叠在一起；而超时清理又删掉了还没被消费
  /// 的本地副本，点保存只会得到「无法打开檔案，因為你沒有權限」。
  ///
  /// 真正要等的是下载弹层：它没上屏时从根 VC present 会被它随后的呈现挤掉。
  /// 弹层出现后从最顶层 VC 弹一次就够——从弹层自己 present 不会和它的呈现
  /// 冲突，这也是这条链路此前唯一缺的东西。
  private func presentFolderPicker(
    local: URL,
    directory: URL,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock,
    attempt: Int = 0
  ) {
    if selectedFolder != nil {
      // 上一个 picker 还挂着：真在屏幕上就别抢，等太久则当残留清掉。
      if let since = folderPickerPresentedAt, Date().timeIntervalSince(since) < pickerStaleAfter {
        try? FileManager.default.removeItem(at: directory)
        reject("busy", "保存选择器正在打开", nil)
        return
      }
      // 呈现被系统丢掉的残留：清掉，别让下载永久锁死。
      folderPicker = nil
      folderPickerPresentedAt = nil
      selectedFolder = nil
    }
    guard let root = Self.rootViewController() else {
      try? FileManager.default.removeItem(at: directory)
      reject("save_unavailable", "当前没有可用的界面", nil)
      return
    }
    // 弹层还没上屏：等它，否则它的呈现会挤掉从根 VC 发起的这次 present。
    if root.presentedViewController == nil, attempt < pickerSettleCount {
      DispatchQueue.main.asyncAfter(deadline: .now() + pickerSettleInterval) { [weak self] in
        guard let self else { return }
        self.presentFolderPicker(
          local: local,
          directory: directory,
          resolve: resolve,
          reject: reject,
          attempt: attempt + 1
        )
      }
      return
    }
    guard let host = Self.topViewController() else {
      try? FileManager.default.removeItem(at: directory)
      reject("save_unavailable", "当前没有可用的界面", nil)
      return
    }

    let picker = UIDocumentPickerViewController(forExporting: [local], asCopy: true)
    // 默认呈现方式本身也是 sheet；它盖在下载弹层上时 UIKit 会把下层
    // 当作 stack 里的次级卡片并改掉圆角。全屏呈现不参与 sheet 堆叠，
    // 关闭选择器后下载弹层的圆角保持不变。
    picker.modalPresentationStyle = .fullScreen
    picker.delegate = self
    folderPicker = picker
    folderPickerPresentedAt = Date()
    selectedFolder = { [weak self] target in
      self?.folderPicker = nil
      self?.folderPickerPresentedAt = nil
      self?.selectedFolder = nil
      // 导出地址不保证可再次读取；用已下载的本地副本交给系统分享或打开。
      if let target { resolve(["uri": local.absoluteString, "path": target.path]) }
      else { try? FileManager.default.removeItem(at: directory); resolve(nil) }
    }
    host.present(picker, animated: true)
  }

  /// 发起带可选 Authorization 的下载任务。
  ///
  /// 远程执行设备的 grant 必须带设备票据才能读到；本地 runtime 的签名链接
  /// 由路径里的 HMAC 授权，传空串就不加这个头。三端行为一致。
  private static func startDownload(_ session: URLSession, source: URL, authorization: String) {
    var request = URLRequest(url: source)
    if !authorization.isEmpty {
      request.setValue(authorization, forHTTPHeaderField: "Authorization")
    }
    session.downloadTask(with: request).resume()
  }

  /// 下载到缓存并返回可交给 <Image> 的 file:// 地址。
  ///
  /// 不走 <Image source={{uri, headers}}>：跨请求认证头在 iOS 的 RN Image
  /// 上支持有限，失败时只表现成一块空白。这条下载路径已被「打开」验证可用，
  /// 图片落本地后 <Image> 只读文件，三端行为一致。
  ///
  /// `cacheKey` 非空时是内容寻址的缓存：同一个键复用已有文件，不再下载。
  /// 键由 JS 按「账号+机器+路径+大小+修改时间」算出，文件一改键就变。
  @objc(cacheRemoteImage:url:transferId:authorization:cacheKey:resolve:reject:)
  func cacheRemoteImage(_ name: String, url: String, transferId: String, authorization: String, cacheKey: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), let source = URL(string: url), ["https", "http"].contains(source.scheme ?? "") else { reject("invalid_file", "文件无效", nil); return }
    let target: URL
    do {
      let dir = try Self.openedDirectory()
      target = cacheKey.isEmpty
        ? dir.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(safeFileName(name))")
        : dir.appendingPathComponent(Self.cacheFileName(cacheKey, name))
    } catch {
      reject("cache_failed", error.localizedDescription, error)
      return
    }
    // 命中：同内容同版本的旧副本直接返回，不再发请求
    if !cacheKey.isEmpty, let size = try? FileManager.default.attributesOfItem(atPath: target.path)[.size] as? Int64 ?? 0, size > 0 {
      resolve(target.absoluteString)
      return
    }
    let emit: (String, Int64, Int64) -> Void = { phase, received, total in
      self.sendEvent(withName: "MonkeyDocumentProgress", body: ["id":transferId, "received":received, "total":total, "phase":phase] as [String:Any])
    }
    emit("download", 0, -1)
    let delegate = WorkspaceDownloadDelegate(progress: { emit("download", $0, $1) }) { tmp, error in
      do {
        if let error { throw error }; guard let tmp else { throw URLError(.badServerResponse) }
        // 先移到 .part 再改名，避免半截文件被下次当成缓存命中
        let partial = target.deletingLastPathComponent().appendingPathComponent("\(target.lastPathComponent).part")
        try? FileManager.default.removeItem(at: partial)
        try FileManager.default.moveItem(at: tmp, to: partial)
        try? FileManager.default.removeItem(at: target)
        try FileManager.default.moveItem(at: partial, to: target)
        resolve(target.absoluteString)
      } catch { reject("cache_failed", error.localizedDescription, error) }
    }
    let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
    MonkeyFileTransfer.startDownload(session, source: source, authorization: authorization)
    session.finishTasksAndInvalidate()
  }

  /// 内容寻址的缓存文件名：`<cacheKey>.<ext>`。
  ///
  /// 键是十六进制，天然是合法文件名。保留扩展名是因为部分解码路径会按后缀
  /// 猜格式，丢了后缀只能靠内容嗅探。
  private static func cacheFileName(_ cacheKey: String, _ name: String) -> String {
    let ext = (name as NSString).pathExtension.lowercased()
    let safeExt = (!ext.isEmpty && ext.count <= 8 && ext.allSatisfy { $0.isLetter || $0.isNumber }) ? ext : nil
    return safeExt.map { "\(cacheKey).\($0)" } ?? cacheKey
  }

  /// 按类目统计本地文件缓存占用。
  ///
  /// 与会话正文归档分开：那边在 AsyncStorage 里由 JS 统计，这边是文件系统
  /// 里的副本。单个目录读不到只记 0 并置 partial，不让整页空掉。
  @objc(cacheUsage:reject:)
  func cacheUsage(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    var categories: [[String: Any]] = []
    var total: Int64 = 0
    var partial = false
    for (category, dir) in Self.cacheDirs() {
      var bytes: Int64 = 0
      var files = 0
      if FileManager.default.fileExists(atPath: dir.path) {
        do {
          let contents = try FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey],
            options: [.skipsHiddenFiles],
          )
          for entry in contents {
            let values = try entry.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
            if values.isRegularFile == true {
              bytes += Int64(values.fileSize ?? 0)
              files += 1
            }
          }
        } catch {
          partial = true
        }
      }
      categories.append(["category": category, "bytes": bytes, "files": files])
      total += bytes
    }
    resolve(["categories": categories, "total": total, "partial": partial])
  }

  /// 删除指定类目的缓存；空数组表示全部。只删内容不删目录本身。
  @objc(clearCache:resolve:reject:)
  func clearCache(_ categories: [String], resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    let wanted = Set(categories)
    for (category, dir) in Self.cacheDirs() {
      if !wanted.isEmpty && !wanted.contains(category) { continue }
      guard let entries = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else { continue }
      for entry in entries { try? FileManager.default.removeItem(at: entry) }
    }
    resolve(nil)
  }

  /// 类目 → 实际目录。顺序即界面顺序；新增目录要同时改三端。
  ///
  /// iOS 上图片副本与「打开」的临时副本共用 opened/ 一个目录（都由
  /// openedDirectory 返回），所以只列一条，不重复计数。
  private static func cacheDirs() -> [(String, URL)] {
    let base = FileManager.default
    let caches = base.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let documents = base.urls(for: .documentDirectory, in: .userDomainMask).first!
    let support = base.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
    return [
      ("images", caches.appendingPathComponent("opened", isDirectory: true)),
      ("logs", caches.appendingPathComponent("app-logs", isDirectory: true)),
      ("crashes", support.appendingPathComponent("crash-logs", isDirectory: true)),
      ("updates", caches.appendingPathComponent("updates", isDirectory: true)),
      ("avatars", documents.appendingPathComponent("avatars", isDirectory: true)),
    ]
  }

  /// 下载到缓存目录后直接用外部应用打开；不弹保存位置选择器。
  ///
  /// 与 downloadDocument 的差别只有一处：省掉 UIDocumentPickerViewController
  /// 导出那一步。用户点「打开」是想立刻看到内容，多一次选目录只是阻碍。
  /// 副本落在 caches/opened/，启动时清掉超过 TTL 的旧文件。
  @objc(openRemoteDocument:url:transferId:authorization:resolve:reject:)
  func openRemoteDocument(_ name: String, url: String, transferId: String, authorization: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), let source = URL(string: url), ["https", "http"].contains(source.scheme ?? "") else { reject("invalid_file", "文件无效", nil); return }
    let emit: (String, Int64, Int64) -> Void = { phase, received, total in
      self.sendEvent(withName: "MonkeyDocumentProgress", body: ["id":transferId, "received":received, "total":total, "phase":phase] as [String:Any])
    }
    // iOS 没有便宜的「谁能打开这个类型」查询；交给 presentOpenInMenu 自己
    // 判断有没有可用应用（返回 false 即没有），避免下载完白等一场大文件
    emit("download", 0, -1)
    let delegate = WorkspaceDownloadDelegate(progress: { emit("download", $0, $1) }) { tmp, error in
      do {
        if let error { throw error }; guard let tmp else { throw URLError(.badServerResponse) }
        let dir = try Self.openedDirectory()
        let safe = safeFileName(name)
        // 名字带时间戳：同名文件二次打开不覆盖外部应用正在读的那一份
        let local = dir.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(safe)")
        try? FileManager.default.removeItem(at: local)
        try FileManager.default.moveItem(at: tmp, to: local)
        let size = try local.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        emit("saving", Int64(size), Int64(size))
        DispatchQueue.main.async {
          Self.presentOpen(for: local, resolve: resolve, reject: reject)
        }
      } catch { reject("open_failed", error.localizedDescription, error) }
    }
    let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
    MonkeyFileTransfer.startDownload(session, source: source, authorization: authorization)
    session.finishTasksAndInvalidate()
  }

  /// 缓存目录下的 opened/；每次进入顺手清掉超期副本。
  private static func openedDirectory() throws -> URL {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("opened", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let cutoff = Date().addingTimeInterval(-openedTTL)
    for entry in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
      let modified = (try? entry.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
      if modified < cutoff { try? FileManager.default.removeItem(at: entry) }
    }
    return dir
  }

  /// 外部应用里有没有能处理该类型的。
  ///
  /// iOS 没有「谁能打开这个类型」的公开查询接口，所以不预检类型，直接下调
  /// documentInteractionController 的菜单；它返回 false 就说明没有可用应用。

  /// 用 UIDocumentInteractionController 交给外部应用。
  ///
  /// 这里不用 UIActivityViewController：那是「分享」，会混进复制、AirDrop 等
  /// 入口；用户点的是「打开」，要的是能读这个文件的应用。
  ///
  /// 控制器必须被强引用到菜单关闭为止，否则选完应用就释放了 —— 所以挂在
  /// openControllers 里，失败时（没弹出菜单）立刻移除，避免一直占着。
  /// 本方法只在主线程调用（documentAction 已 dispatch 到 main），不需要锁。
  private static func presentOpen(for file: URL, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let host = topViewController() else { reject("unavailable", "当前没有可用的界面", nil); return }
    let controller = UIDocumentInteractionController(url: file)
    openControllers.append(controller)
    let presented = controller.presentOpenInMenu(from: host.view.bounds, in: host.view, animated: true)
    if presented { resolve(nil) } else {
      openControllers.removeAll { $0 === controller }
      try? FileManager.default.removeItem(at: file)
      reject("unavailable", "没有能打开此类文件的应用", nil)
    }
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
        Self.openDocuments(resolve: resolve, reject: reject)
      }
    }
  }

  /// 打开「文件」app。
  ///
  /// iOS 没有「在文件夹中显示」的 API，也没有鸿蒙那种 filemanager://openDirectory。
  /// 下载时的保存位置由用户在 UIDocumentPicker 里选定，落点在各处，我们也无权
  /// 再指过去。shareddocuments:// 是唯一能进「文件」app 的入口，用户在那里自己
  /// 找——比原来的「用某个应用预览」更贴近「我要找这个文件」的意图。
  private static func openDocuments(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let url = URL(string: "shareddocuments://") else { reject("unavailable", "无法打开「文件」", nil); return }
    UIApplication.shared.open(url, options: [:]) { opened in
      if opened { resolve(nil) } else { reject("unavailable", "无法打开「文件」", nil) }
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

  /// RN 内容卸载先于 UIKit 完成退场；不能让已经消失的 sheet 再 present。
  @objc(waitForAttachmentSheetDismissal:reject:)
  func waitForAttachmentSheetDismissal(_ resolve: @escaping RCTPromiseResolveBlock,
                                       reject: @escaping RCTPromiseRejectBlock) {
    func check(_ attempt: Int) {
      guard let root = Self.rootViewController() else {
        reject("uploads_unavailable", "当前没有可用的界面", nil); return
      }
      let host = Self.deepest(root)
      if root.presentedViewController == nil && host.viewIfLoaded?.window != nil &&
          host.transitionCoordinator == nil && !host.isBeingDismissed {
        resolve(nil); return
      }
      guard attempt < pickerSettleCount * 3 else {
        reject("uploads_unavailable", "附件面板尚未关闭", nil); return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + pickerSettleInterval) { check(attempt + 1) }
    }
    DispatchQueue.main.async { check(0) }
  }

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
    rootViewController().map(deepest)
  }

  /// 当前 key window 的根视图控制器。
  private static func rootViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
    let window = scenes
      .flatMap { $0.windows }
      .first { $0.isKeyWindow } ?? scenes.first?.windows.first
    return window?.rootViewController
  }

  /// 沿「已呈现的模态」和导航／标签容器走到最顶层。
  ///
  /// 只跟 presentedViewController 不够：原生栈里的页面挂在
  /// UINavigationController 上，直接拿根 VC 去 present 会落到错误的宿主。
  private static func deepest(_ controller: UIViewController) -> UIViewController {
    if let presented = controller.presentedViewController { return deepest(presented) }
    if let navigation = controller as? UINavigationController, let top = navigation.topViewController {
      return deepest(top)
    }
    if let tabs = controller as? UITabBarController, let selected = tabs.selectedViewController {
      return deepest(selected)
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
