package com.chaitin.monkeyai

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

/**
 * 本机文件选择与上传数据面。
 *
 * 为什么放在原生：RN 没有打开系统文件选择器的通用接口，而附件上传又必须先算
 * SHA-256 再分块 PUT 到设备 /uploads/{uploadId}。逐块把字节搬到 JS 层既慢
 * 又要多一份 base64 内存，所以选择、摘要、传输都在这里完成，JS 只负责编排
 * （create → upload → complete）并把进度画到界面上。
 *
 * 与协议的分工见 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §8.8.2：
 * 控制面 `_monkeyai/uploads/{create,status,complete,cancel}` 走 ACP，字节走 HTTP，
 * header 为 Authorization / Upload-Session-ID / Upload-Offset。
 */
class FileTransferModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), ActivityEventListener {

  /** 这次拉起的选择器要选什么；onActivityResult 据此决定怎么处理结果。 */
  private enum class PickKind { FILE, IMAGE }

  private var pendingPick: Promise? = null
  /**
   * 一次等待中的下载。
   *
   * authorization 是远程模式下的设备票据（`Bearer <ticket>`）；本地 runtime 的
   * 签名链接由路径里的签名授权，传空串即可。这里只把它塞进请求头。
   */
  private data class Download(
      val url: String,
      val id: String,
      val authorization: String,
      val promise: Promise,
  )
  private var pendingSave: Download? = null
  /** 「打开」一次只允许一个：并发会互相覆盖剪贴板与 chooser。 */
  @Volatile private var openPending = false

  @ReactMethod
  fun downloadDocument(name: String, url: String, transferId: String, authorization: String, promise: Promise) {
    val activity = reactApplicationContext.currentActivity
    if (activity == null || pendingSave != null) { promise.reject("save_unavailable", "无法打开文件选择器"); return }
    try {
      pendingSave = Download(url, transferId, authorization, promise)
      activity.startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        putExtra(Intent.EXTRA_TITLE, name)
      }, REQUEST_SAVE)
    } catch (e: Exception) { pendingSave = null; promise.reject("save_failed", e) }
  }

  @ReactMethod
  fun documentAction(value: String, share: Boolean, promise: Promise) {
    try {
      val uri = Uri.parse(value); require(uri.scheme == "content")
      val mime = reactApplicationContext.contentResolver.getType(uri) ?: "application/octet-stream"
      val activity = requireNotNull(reactApplicationContext.currentActivity)
      if (share) {
        val intent = Intent(Intent.ACTION_SEND).apply { type = mime; putExtra(Intent.EXTRA_STREAM, uri) }
        intent.clipData = ClipData.newRawUri("file", uri)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.startActivity(Intent.createChooser(intent, null))
      } else {
        activity.startActivity(locateIntent(uri))
      }
      promise.resolve(null)
    } catch (e: Exception) { promise.reject("unavailable", e) }
  }

  /**
   * 在系统文件管理器里定位文件。
   *
   * Android 没有「在文件夹中显示」这样的 API。最接近的是 ACTION_OPEN_DOCUMENT
   * 配 EXTRA_INITIAL_URI：打开系统文件界面并把初始位置定在该文件所在目录，
   * 用户能直接看到它。
   *
   * EXTRA_INITIAL_URI 从 API 26 才有；minSdk 是 24，更早的系统会忽略它，
   * 仍然打开文件界面但停在默认位置，作为兜底可以接受。
   */
  private fun locateIntent(uri: Uri): Intent =
      Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        setType("*/*")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          putExtra(DocumentsContract.EXTRA_INITIAL_URI, uri)
        }
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }

  /**
   * 下载到应用缓存目录，再用外部应用打开。
   *
   * 与 downloadDocument 的区别：不弹保存位置选择器。用户点「打开」是想立刻
   * 看到内容，多一次选目录只是阻碍。副本放在 cacheDir/opened/，进程内按文件
   * 名（含时间戳）保留一段时间，启动时清理过期项，不占长期空间。
   */
  @ReactMethod
  fun openRemoteDocument(name: String, url: String, transferId: String, authorization: String, promise: Promise) {
    val activity = reactApplicationContext.currentActivity
    if (activity == null) { promise.reject("unavailable", "当前没有可用的界面"); return }
    if (openPending) { promise.reject("busy", "已有文件在打开"); return }
    openPending = true
    Thread {
      try {
        val mime = android.webkit.MimeTypeMap.getSingleton()
            .getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
            ?: "application/octet-stream"
        val target = stagedFile(name)
        reportDownload(transferId, 0, -1)
        try {
          val conn = URL(url).openConnection() as HttpURLConnection
          try {
            if (conn is HttpsURLConnection) TlsTrust.applyTo(conn, reactApplicationContext)
            conn.connectTimeout = 20000; conn.readTimeout = 60000
            if (authorization.isNotEmpty()) conn.setRequestProperty("Authorization", authorization)
            require(conn.responseCode == 200) { "HTTP ${conn.responseCode}" }
            val total = conn.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
            conn.inputStream.use { input ->
              target.outputStream().use { output ->
                val buffer = ByteArray(65536); var received = 0L; var last = 0L
                while (true) {
                  val size = input.read(buffer); if (size < 0) break
                  output.write(buffer, 0, size); received += size
                  val now = android.os.SystemClock.elapsedRealtime()
                  if (now - last >= 150) { reportDownload(transferId, received, total); last = now }
                }
                require(total < 0 || total == received)
                reportDownload(transferId, received, received, "saving")
              }
            }
          } finally { conn.disconnect() }
        } catch (error: Exception) {
          target.delete()
          throw error
        }
        /*
          交给 FileProvider，content:// 才能跨进程授予读权限（file:// 在 7.0+ 直接抛）。

          这里调基类的静态方法：getUriForFile 按 authority 参数选 provider，
          manifest 里那条用的是 WorkspaceFileProvider 子类（见该类的注释），
          所以 authority 换成 .workspacefiles 才真正落到我们自己的 <paths> 上。
        */
        val uri = FileProvider.getUriForFile(
            reactApplicationContext,
            "${reactApplicationContext.packageName}.workspacefiles",
            target,
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, mime)
          clipData = ClipData.newRawUri("file", uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val resolved = reactApplicationContext.packageManager
            .queryIntentActivities(intent, 0)
            .filter { it.activityInfo.packageName != reactApplicationContext.packageName }
        if (resolved.isEmpty()) {
          target.delete()
          promise.reject("unavailable", "没有能打开此类文件的应用")
          return@Thread
        }
        /*
          恢复 createChooser：与旧版【用系统应用打开】行为一致，每次都让用户
          选择用哪个应用。

          之前点这里闪退的根因不在 chooser，而在 provider 注册冲突——三个
          provider 共用 androidx.core.content.FileProvider 这个类名，system 只
          保留第一个，chooser 查这个 URI 的显示名时就抛 SecurityException。
          改成独立的 WorkspaceFileProvider 子类后，URI 与 <paths> 能对上，
          chooser 可以正常解析。
        */
        activity.startActivity(Intent.createChooser(intent, null))
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("open_failed", e)
      } finally { openPending = false }
    }.start()
  }


  /**
   * 下载到缓存并返回可交给 <Image> 的地址。
   *
   * 为什么不直接用 <Image source={{uri, headers}}>：跨请求认证头在各端的
   * 支持并不一致（Fresco 有实现，RNOH / iOS 未必照做），失败时又只表现成
   * 一块空白，没有任何错误信息。走这条已跑通的下载路径，图片落在本地，
   * <Image> 只读本地文件，三端行为一致。
   *
   * 返回 content:// 而不是 file://：Fresco 读 file:// 需要额外的文件系统
   * 权限配置，content:// 由 FileProvider 统一授权，本进程内也可靠。
   *
   * `cacheKey` 非空时是内容寻址的缓存：同一个键复用已有文件，不再下载。
   * 键由 JS 按「账号+机器+路径+大小+修改时间」算出，文件一改键就变，
   * 不会拿旧内容冒充新版。空串表示不缓存（老服务端没给大小/时间）。
   */
  @ReactMethod
  fun cacheRemoteImage(name: String, url: String, transferId: String, authorization: String, cacheKey: String, promise: Promise) {
    Thread {
      try {
        val target = if (cacheKey.isEmpty()) stagedFile(name) else cachedFile(cacheKey, name)
        if (cacheKey.isNotEmpty() && target.isFile && target.length() > 0) {
          // 命中的是同内容同版本的旧副本，直接把地址给它
          promise.resolve(uriFor(target))
          return@Thread
        }
        reportDownload(transferId, 0, -1)
        /*
          先写 .part 再改名：并发或中途失败时不会留下一个「看起来完整、
          其实只写了一半」的文件被下一次请求当成缓存命中。
        */
        val partial = File(target.parentFile, "${target.name}.part")
        try {
          val conn = URL(url).openConnection() as HttpURLConnection
          try {
            if (conn is HttpsURLConnection) TlsTrust.applyTo(conn, reactApplicationContext)
            conn.connectTimeout = 20000; conn.readTimeout = 60000
            if (authorization.isNotEmpty()) conn.setRequestProperty("Authorization", authorization)
            require(conn.responseCode == 200) { "HTTP ${conn.responseCode}" }
            conn.inputStream.use { input -> partial.outputStream().use { input.copyTo(it) } }
          } finally { conn.disconnect() }
          partial.renameTo(target)
        } catch (error: Exception) {
          partial.delete()
          throw error
        }
        promise.resolve(uriFor(target))
      } catch (e: Exception) {
        promise.reject("cache_failed", e)
      }
    }.start()
  }

  private fun uriFor(file: File): String =
      FileProvider.getUriForFile(
          reactApplicationContext,
          "${reactApplicationContext.packageName}.workspacefiles",
          file,
      ).toString()

  /**
   * 内容寻址的缓存文件：`<cacheKey>.<ext>`。
   *
   * 键是十六进制，天然是合法文件名，不会再拼进路径分隔符。保留扩展名是因为
   * 有的解码器（含 ArkUI）会按后缀猜格式，丢了后缀就只能靠内容嗅探。
   */
  private fun cachedFile(cacheKey: String, name: String): File {
    val dir = File(reactApplicationContext.cacheDir, "images").apply { mkdirs() }
    val ext = name.substringAfterLast('.', "").lowercase().takeIf { it.isNotEmpty() && it.length <= 8 && it.all { ch -> ch.isLetterOrDigit() } }
    return File(dir, if (ext == null) cacheKey else "$cacheKey.$ext")
  }

  /**
   * 按类目统计本地文件缓存占用。
   *
   * 与「本机缓存」（会话正文归档）分开：那边在 AsyncStorage 里，由 JS 统计；
   * 这边是文件系统里的副本，必须问原生。两类语义不同，混在一起用户看不懂。
   *
   * 单个目录读不到只把它记为 0 并置 partial，不让整页空掉。
   */
  @ReactMethod
  fun cacheUsage(promise: Promise) {
    Thread {
      try {
        val categories = Arguments.createArray()
        var total = 0L
        var partial = false
        for (entry in cacheDirs()) {
          val (category, dir) = entry
          val usage = try {
            dirUsage(dir)
          } catch (e: Exception) {
            partial = true
            null
          }
          val item = Arguments.createMap().apply {
            putString("category", category)
            putDouble("bytes", (usage?.first ?: 0L).toDouble())
            putDouble("files", (usage?.second ?: 0).toDouble())
          }
          categories.pushMap(item)
          total += usage?.first ?: 0L
        }
        promise.resolve(Arguments.createMap().apply {
          putArray("categories", categories)
          putDouble("total", total.toDouble())
          putBoolean("partial", partial)
        })
      } catch (e: Exception) {
        promise.reject("cache_usage_failed", e)
      }
    }.start()
  }

  /**
   * 删除指定类目的缓存；传空数组表示全部。
   *
   * 只删内容不删目录本身：目录是后续读取的落点，删掉还得重建，且可能与
   * 正在写入的请求抢同一个路径。
   */
  @ReactMethod
  fun clearCache(categories: ReadableArray, promise: Promise) {
    Thread {
      try {
        val wanted = HashSet<String>()
        for (index in 0 until categories.size()) {
          categories.getString(index)?.let { wanted.add(it) }
        }
        for ((category, dir) in cacheDirs()) {
          if (wanted.isNotEmpty() && !wanted.contains(category)) continue
          dir.listFiles()?.forEach { runCatching { it.deleteRecursively() } }
        }
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("cache_clear_failed", e)
      }
    }.start()
  }

  /**
   * 类目 → 实际目录。
   *
   * 顺序即界面顺序。「本机缓存」页展示的就是这里列出的东西，新增目录要
   * 同时改这里和三端的对应实现。
   */
  private fun cacheDirs(): List<Pair<String, File>> {
    val cache = reactApplicationContext.cacheDir
    val files = reactApplicationContext.filesDir
    return listOf(
        "images" to File(cache, "images"),
        "opened" to File(cache, "opened"),
        "logs" to File(files, "app-logs"),
        "crashes" to File(files, "crash-logs"),
        "updates" to File(files, "app-updates"),
        "avatars" to File(files, "avatars"),
    )
  }

  /** 目录占用：字节数 + 文件数。目录不存在时是 0，不算异常。 */
  private fun dirUsage(dir: File): Pair<Long, Int> {
    if (!dir.isDirectory) return 0L to 0
    var bytes = 0L
    var files = 0
    dir.walkTopDown().forEach { file ->
      if (file.isFile) {
        bytes += file.length()
        files += 1
      }
    }
    return bytes to files
  }

  /**
   * 缓存目录下的待打开文件。
   *
   * 文件名带上时间戳：同名文件二次打开不会覆盖正在被外部应用读着的那一份。
   */
  private fun stagedFile(name: String): File {
    val dir = File(reactApplicationContext.cacheDir, "opened").apply { mkdirs() }
    pruneOpenedFiles(dir)
    val safe = name.replace(Regex("""[/\\:*?"<>|\u0000-\u001f]"""), "_").take(120).ifBlank { "file" }
    return File(dir, "${System.currentTimeMillis()}-$safe")
  }

  /** 清掉超期的缓存副本；打不开或删不掉都跳过，不影响这次打开。 */
  private fun pruneOpenedFiles(dir: File) {
    val cutoff = System.currentTimeMillis() - OPENED_TTL_MS
    dir.listFiles()?.forEach { file ->
      val created = file.name.substringBefore('-').toLongOrNull()
      if (created != null && created < cutoff) { runCatching { file.delete() } }
    }
  }

  private fun reportDownload(id: String, received: Long, total: Long, phase: String = "download") {
    reactApplicationContext.emitDeviceEvent("MonkeyDocumentProgress", Arguments.createMap().apply {
      putString("id", id); putString("phase", phase); putDouble("received", received.toDouble()); putDouble("total", total.toDouble())
    })
  }

  /** 正在等待哪一类选择结果；onActivityResult 靠它分派。 */
  private var pendingKind: PickKind? = null

  init {
    context.addActivityEventListener(this)
  }

  override fun getName() = "MonkeyFileTransfer"

  /** 打开系统文件选择器；取消时 resolve(null)。 */
  @ReactMethod
  fun pick(promise: Promise) {
    val activity = reactApplicationContext.currentActivity
    if (activity == null) {
      promise.reject("uploads_unavailable", "当前没有可用的界面")
      return
    }
    if (pendingPick != null) {
      promise.reject("upload_busy", "已有文件选择器在打开")
      return
    }
    pendingPick = promise
    pendingKind = PickKind.FILE
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      setType("*/*")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
      activity.startActivityForResult(intent, REQUEST_PICK)
    } catch (error: Exception) {
      pendingPick = null
      promise.reject("uploads_unavailable", error.message)
    }
  }

  /**
   * 打开相册选一张图片，并**复制进应用私有目录**后返回 file:// 路径。
   *
   * 为什么不直接返回相册 uri：相册授权的有效期只到进程结束，
   * 而头像要长期显示——今天选完、明天打开 App 就已经读不到了。
   * 文件名带随机串，避免多次替换互相覆盖。
   *
   * 选择器分两档：
   * - Android 13+ 用系统的 Photo Picker（ACTION_PICK_IMAGES），
   *   它不需要任何存储权限，也不会让应用看到整个相册；
   * - 12 及以下退回 ACTION_GET_CONTENT 加 image 类型过滤，同样不需要权限。
   * 不用 ACTION_PICK + MediaStore：那需要 READ_EXTERNAL_STORAGE。
   */
  @ReactMethod
  fun pickImage(promise: Promise) {
    val activity = reactApplicationContext.currentActivity
    if (activity == null) {
      promise.reject("uploads_unavailable", "当前没有可用的界面")
      return
    }
    if (pendingPick != null) {
      promise.reject("upload_busy", "已有选择器在打开")
      return
    }
    pendingPick = promise
    pendingKind = PickKind.IMAGE
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      Intent(MediaStore.ACTION_PICK_IMAGES).apply {
        type = "image/*"
      }
    } else {
      Intent(Intent.ACTION_GET_CONTENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "image/*"
      }
    }
    try {
      activity.startActivityForResult(intent, REQUEST_PICK)
    } catch (error: Exception) {
      pendingPick = null
      pendingKind = null
      promise.reject("uploads_unavailable", error.message)
    }
  }

  override fun onActivityResult(
      activity: Activity,
      requestCode: Int,
      resultCode: Int,
      data: Intent?,
  ) {
    if (requestCode == REQUEST_SAVE) {
      val (url, id, authorization, promise) = pendingSave ?: return
      pendingSave = null
      val uri = data?.data
      if (resultCode != Activity.RESULT_OK || uri == null) { promise.resolve(null); return }
      reportDownload(id, 0, -1)
      Thread {
        try {
          val conn = URL(url).openConnection() as HttpURLConnection
          try {
            if (conn is HttpsURLConnection) TlsTrust.applyTo(conn, reactApplicationContext)
            conn.connectTimeout = 20000; conn.readTimeout = 60000
            if (authorization.isNotEmpty()) conn.setRequestProperty("Authorization", authorization)
            require(conn.responseCode == 200) { "HTTP ${conn.responseCode}" }
            val total = conn.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
            conn.inputStream.use { input ->
              requireNotNull(reactApplicationContext.contentResolver.openOutputStream(uri, "wt")).use { output ->
                val buffer = ByteArray(65536); var received = 0L; var last = 0L
                while (true) {
                  val size = input.read(buffer); if (size < 0) break
                  output.write(buffer, 0, size); received += size
                  val now = android.os.SystemClock.elapsedRealtime()
                  if (now - last >= 150) { reportDownload(id, received, total); last = now }
                }
                require(total < 0 || total == received)
                reportDownload(id, received, received, "saving")
              }
            }
          } finally { conn.disconnect() }
          promise.resolve(Arguments.createMap().apply { putString("uri", uri.toString()); putString("path", uri.lastPathSegment ?: uri.toString()) })
        } catch (e: Exception) { promise.reject("save_failed", e) }
      }.start()
      return
    }
    if (requestCode != REQUEST_PICK) return
    val promise = pendingPick ?: return
    val kind = pendingKind
    pendingPick = null
    pendingKind = null
    if (resultCode != Activity.RESULT_OK || data?.data == null) {
      promise.resolve(null)
      return
    }
    val uri = data.data!!
    if (kind == PickKind.IMAGE) {
      try {
        promise.resolve(copyIntoPrivateStorage(uri))
      } catch (error: Exception) {
        promise.reject("upload_source_unavailable", error.message)
      }
      return
    }
    // 上传发生在用户按下发送之后，可能已经过了几分钟；尽量把读权限留到那时。
    try {
      reactApplicationContext.contentResolver.takePersistableUriPermission(
          uri,
          Intent.FLAG_GRANT_READ_URI_PERMISSION,
      )
    } catch (_: SecurityException) {
      /* 有的 provider 不支持持久授权，本次进程内仍然可读 */
    }
    /*
      图片额外复制一份进私有目录。

      content:// 的授权只到进程结束，而气泡里的图片要一直显示：
      今天发出、明天打开 App 时那张图就读不到了（pill 还在、写着「无法加载」）。
      相册照片经文档选择器选中时更是必然如此——那个 provider 通常不给持久授权。
      其它类型不需要内联预览，复制整份文件没有收益（最大 64 MB）。
    */
    if (isImage(uri)) {
      try {
        promise.resolve(copyIntoPrivateStorage(uri, "attachments"))
      } catch (error: Exception) {
        // 复制失败不该让附件整体失败：退回原 URI，仍可上传与发送
        promise.resolve(describe(uri))
      }
      return
    }
    try {
      promise.resolve(describe(uri))
    } catch (error: Exception) {
      promise.reject("upload_source_unavailable", error.message)
    }
  }

  /**
   * 把选中的图片复制进应用私有目录，返回 file:// 路径。
   *
   * 后缀沿用原文件；拿不到后缀时按 .jpg 处理——这几张图只需要「能显示」，
   * 不参与协议协商，猜错格式的代价只是 Decode 失败一次。
   *
   * @param dirName 头像用 `avatars`，聊天附件用 `attachments`：
   *                附件会参与上传，不能和头像混在一处被清理逻辑误删。
   */
  private fun copyIntoPrivateStorage(
      uri: Uri,
      dirName: String = "avatars",
  ): com.facebook.react.bridge.WritableMap {
    val source = describe(uri)
    val originalName = source.getString("name") ?: "image.jpg"
    val suffix = originalName.substringAfterLast('.', "").lowercase()
    val extension = if (suffix in IMAGE_SUFFIXES) suffix else "jpg"
    val dir = File(reactApplicationContext.filesDir, dirName).apply { mkdirs() }
    val target = File(dir, "${UUID.randomUUID()}.$extension")
    reactApplicationContext.contentResolver.openInputStream(uri)?.use { input ->
      target.outputStream().use { output -> input.copyTo(output) }
    } ?: throw IllegalStateException("读不到选中的图片")

    return Arguments.createMap().apply {
      putString("uri", Uri.fromFile(target).toString())
      /*
        名字回原文件名：气泡里写的是 IMG_2893.jpg，不是一串 UUID。
        头像不看 name，多带一个字段没有副作用。
      */
      putString("name", originalName)
      putDouble("size", target.length().toDouble())
    }
  }

  /** 选中的是不是图片：只按 MIME 判，不看扩展名（相册里的名字五花八门）。 */
  private fun isImage(uri: Uri): Boolean {
    val type = try {
      reactApplicationContext.contentResolver.getType(uri)
    } catch (_: Exception) {
      null
    }
    return type?.startsWith("image/") == true
  }

  override fun onNewIntent(intent: Intent) = Unit

  /** 流式计算 SHA-256；create 上传槽位时必须带。 */
  @ReactMethod
  fun digest(uri: String, promise: Promise) {
    Thread {
      try {
        val hash = MessageDigest.getInstance("SHA-256")
        openStream(uri).use { input ->
          val buffer = ByteArray(DIGEST_BUFFER_BYTES)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            hash.update(buffer, 0, read)
          }
        }
        promise.resolve(hash.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) })
      } catch (error: Exception) {
        promise.reject("upload_source_unavailable", error.message)
      }
    }.start()
  }

  /**
   * 从 offset 开始分块 PUT，直到 size。
   *
   * 每次请求带 Upload-Offset，服务端回 Upload-Offset 作为下一块的起点；
   * 断线重试时传新的 offset 即可续传，这也是协议要求按服务端偏移推进的原因。
   */
  @ReactMethod
  fun upload(options: ReadableMap, promise: Promise) {
    val uri = options.optionalString("uri")
    val url = options.optionalString("url")
    val token = options.optionalString("token")
    val sessionId = options.optionalString("sessionId")
    val uploadId = options.optionalString("uploadId")
    val size = if (options.hasKey("size")) options.getDouble("size").toLong() else -1L
    val offset = if (options.hasKey("offset")) options.getDouble("offset").toLong() else 0L
    val chunkBytes = if (options.hasKey("chunkBytes")) {
      options.getDouble("chunkBytes").toLong()
    } else {
      DEFAULT_CHUNK_BYTES
    }
    if (uri == null || url == null || token == null || sessionId == null || uploadId == null) {
      promise.reject("invalid_upload_request", "缺少上传参数")
      return
    }
    if (size < 0 || size > MAX_FILE_BYTES || offset < 0 || offset > size) {
      promise.reject("invalid_upload_request", "文件大小或偏移不合法")
      return
    }
    if (chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) {
      promise.reject("invalid_upload_request", "分块大小不合法")
      return
    }

    Thread {
      try {
        val result = transfer(uri, url, token, sessionId, uploadId, size, offset, chunkBytes)
        promise.resolve(result)
      } catch (error: UploadFailure) {
        promise.reject(error.code, error.message)
      } catch (error: Exception) {
        promise.reject("upload_transfer_failed", error.message)
      }
    }.start()
  }

  private fun transfer(
      uri: String,
      url: String,
      token: String,
      sessionId: String,
      uploadId: String,
      size: Long,
      startOffset: Long,
      chunkBytes: Long,
  ): com.facebook.react.bridge.WritableMap {
    var offset = startOffset
    val buffer = ByteArray(chunkBytes.toInt())
    emitProgress(uploadId, offset, size)
    openStream(uri).use { input ->
      skipFully(input, offset)
      while (offset < size) {
        val want = minOf(chunkBytes, size - offset).toInt()
        val read = readFully(input, buffer, want)
        if (read <= 0) {
          throw UploadFailure("upload_source_changed", "文件在读取过程中变短了")
        }
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
          requestMethod = "PUT"
          doOutput = true
          connectTimeout = CONNECT_TIMEOUT_MS
          readTimeout = IO_TIMEOUT_MS
          setFixedLengthStreamingMode(read)
          setRequestProperty("Authorization", "Bearer $token")
          setRequestProperty("Upload-Session-ID", sessionId)
          setRequestProperty("Upload-Offset", offset.toString())
          setRequestProperty("Content-Type", "application/octet-stream")
        }
        if (connection is HttpsURLConnection) {
          TlsTrust.applyTo(connection, reactApplicationContext)
        }
        try {
          connection.outputStream.use { it.write(buffer, 0, read) }
          val status = connection.responseCode
          if (status != HttpURLConnection.HTTP_NO_CONTENT) {
            throw UploadFailure(errorCode(connection, status), "上传返回 HTTP $status")
          }
          // 服务端给出的下一块起点才是权威值：重试后本地计数可能与它不同
          offset = connection.getHeaderField("Upload-Offset")?.toLongOrNull() ?: (offset + read)
        } finally {
          connection.disconnect()
        }
        emitProgress(uploadId, offset, size)
      }
    }
    return Arguments.createMap().apply {
      putDouble("offset", offset.toDouble())
      putDouble("total", size.toDouble())
    }
  }

  private fun errorCode(connection: HttpURLConnection, status: Int): String {
    val body = try {
      (connection.errorStream ?: connection.inputStream)?.bufferedReader()?.use { it.readText() }
    } catch (_: Exception) {
      null
    }
    val code = body?.let { text ->
      Regex("\"code\"\\s*:\\s*\"([^\"]+)\"").find(text)?.groupValues?.getOrNull(1)
    }
    if (code != null) return code
    return when (status) {
      401, 403 -> "upload_storage_unavailable"
      404 -> "upload_not_found"
      409 -> "upload_offset_mismatch"
      410 -> "upload_expired"
      413 -> "upload_too_large"
      429 -> "upload_busy"
      else -> "upload_transfer_failed"
    }
  }

  private fun describe(uri: Uri): com.facebook.react.bridge.WritableMap {
    var name = uri.lastPathSegment?.substringAfterLast('/') ?: "file"
    var size = -1L
    reactApplicationContext.contentResolver.query(
        uri,
        arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
        null,
        null,
        null,
    )?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex)
        val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
      }
    }
    if (size < 0) {
      reactApplicationContext.contentResolver.openAssetFileDescriptor(uri, "r")?.use {
        size = it.length
      }
    }
    return Arguments.createMap().apply {
      putString("uri", uri.toString())
      putString("name", name)
      putDouble("size", size.toDouble())
    }
  }

  private fun openStream(uri: String): InputStream =
      reactApplicationContext.contentResolver.openInputStream(Uri.parse(uri))
          ?: throw UploadFailure("upload_source_unavailable", "读不到这个文件")

  private fun skipFully(input: InputStream, count: Long) {
    var remaining = count
    while (remaining > 0) {
      val skipped = input.skip(remaining)
      if (skipped > 0) {
        remaining -= skipped
        continue
      }
      // skip 可以返回 0；用一次单字节读推进，否则会空转
      if (input.read() < 0) {
        throw UploadFailure("upload_source_changed", "文件在读取过程中变短了")
      }
      remaining -= 1
    }
  }

  private fun readFully(input: InputStream, buffer: ByteArray, want: Int): Int {
    var filled = 0
    while (filled < want) {
      val read = input.read(buffer, filled, want - filled)
      if (read < 0) break
      filled += read
    }
    return filled
  }

  private fun emitProgress(uploadId: String, sent: Long, total: Long) {
    val payload = Arguments.createMap().apply {
      putString("uploadId", uploadId)
      putDouble("sent", sent.toDouble())
      putDouble("total", total.toDouble())
    }
    // 进度事件从工作线程发出，切到 UI 队列再交给 JS，避免并发写桥
    reactApplicationContext.runOnUiQueueThread {
      reactApplicationContext.emitDeviceEvent(UPLOAD_PROGRESS_EVENT, payload)
    }
  }

  private fun ReadableMap.optionalString(key: String): String? =
      if (hasKey(key) && !isNull(key)) getString(key) else null

  private class UploadFailure(val code: String, message: String? = null) :
      Exception(message ?: code)

  companion object {
    private const val REQUEST_PICK = 0x4d41
    private const val REQUEST_SAVE = 0x4d53
    /** 「打开」的缓存副本保留多久：够外部应用读完，又不至于长期堆积。 */
    private const val OPENED_TTL_MS = 24 * 60 * 60 * 1000L
    /** 头像允许的后缀；不在表里的按 jpg 存。 */
    private val IMAGE_SUFFIXES = setOf("jpg", "jpeg", "png", "webp", "gif", "heic", "bmp")
    private const val UPLOAD_PROGRESS_EVENT = "MonkeyFileUploadProgress"
    private const val DIGEST_BUFFER_BYTES = 64 * 1024
    private const val DEFAULT_CHUNK_BYTES = 512L * 1024
    private const val MAX_CHUNK_BYTES = 1024L * 1024
    private const val MAX_FILE_BYTES = 64L * 1024 * 1024
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val IO_TIMEOUT_MS = 60_000
  }
}
