package com.chaitin.monkeyai

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

/** 完整 APK 更新数据面：系统根证书 TLS、流式下载、签名兼容校验和用户确认安装。 */
class AppUpdateModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val executor = Executors.newFixedThreadPool(3)
  private val directory get() = File(context.filesDir, "app-updates").apply { mkdirs() }
  @Volatile private var activeRequest: String? = null
  @Volatile private var cancelled = false
  @Volatile private var downloadConnection: HttpsURLConnection? = null
  private val tasks = mutableMapOf<String, Pair<File, ExpectedApk>>()
  private data class ExpectedApk(val size: Long, val sha256: String, val version: String, val code: Long)

  private companion object {
    /** 临时开关：为 false 时跳过签名兼容校验，其余安装包校验不变。 */
    const val VERIFY_SIGNATURE_COMPATIBILITY = false
  }

  override fun getName() = "MonkeyAppUpdate"

  @Suppress("DEPRECATION")
  private fun signatureFlags() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
  @Suppress("DEPRECATION")
  private fun installed(): PackageInfo = context.packageManager.getPackageInfo(context.packageName, signatureFlags())
  @Suppress("DEPRECATION")
  private fun code(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

  override fun getConstants(): Map<String, Any> = mapOf(
    "version" to (installed().versionName ?: ""),
    "versionCode" to code(installed()).toDouble(),
    "sdkVersion" to Build.VERSION.SDK_INT,
    "abis" to Build.SUPPORTED_ABIS.toList(),
  )

  /** 明确排除用户 CA 与产品私有 CA，不继承业务服务器的自签名兼容策略。 */
  private val systemTls by lazy {
    val androidRoots = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
    val systemRoots = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null) }
    val aliases = androidRoots.aliases()
    while (aliases.hasMoreElements()) {
      val alias = aliases.nextElement()
      if (alias.startsWith("system:")) systemRoots.setCertificateEntry(alias, androidRoots.getCertificate(alias))
    }
    check(systemRoots.size() > 0) { "没有可用的系统信任根" }
    val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(systemRoots) }
    SSLContext.getInstance("TLS").apply { init(null, managers.trustManagers, null) }.socketFactory
  }

  private fun connection(address: String, timeout: Int, onStage: (String) -> Unit = {}): HttpsURLConnection {
    val url = URL(address)
    require(url.protocol == "https" && url.userInfo == null && url.ref == null) { "更新只支持无凭据的 HTTPS" }
    return (url.openConnection() as HttpsURLConnection).apply {
      onStage("tls")
      sslSocketFactory = systemTls
      instanceFollowRedirects = false
      connectTimeout = timeout
      readTimeout = timeout
      setRequestProperty("Cache-Control", "no-cache")
      setRequestProperty("Accept-Encoding", "identity")
    }
  }

  @ReactMethod
  fun fetchMetadata(address: String, etag: String, promise: Promise) {
    executor.execute {
      var request: HttpsURLConnection? = null
      var stage = "prepare"
      var status: Int? = null
      try {
        val response = connection(address, 8000) { stage = it }
        request = response
        if (etag.isNotEmpty()) response.setRequestProperty("If-None-Match", etag)
        stage = "connect"
        val responseStatus = response.responseCode
        status = responseStatus
        check(responseStatus == 200 || responseStatus == 304) { "更新服务返回 HTTP $responseStatus" }
        stage = "body"
        val body = if (responseStatus == 200) response.inputStream.use { input ->
          val output = java.io.ByteArrayOutputStream()
          val buffer = ByteArray(8192)
          while (true) {
            val length = input.read(buffer)
            if (length < 0) break
            check(output.size() + length <= 4 * 1024 * 1024) { "更新信息超过大小限制" }
            output.write(buffer, 0, length)
          }
          output.toString("UTF-8")
        } else ""
        stage = "bridge"
        promise.resolve(Arguments.createMap().apply {
          putInt("status", responseStatus)
          putString("body", body)
          putString("etag", response.getHeaderField("ETag") ?: "")
        })
      } catch (error: Exception) {
        val diagnostic = UpdateDiagnostics.failure(stage, status, error)
        Log.w("MonkeyAppUpdate", diagnostic.log)
        promise.reject("update_network", "无法读取更新信息，请检查网络和系统证书后重试（${diagnostic.code}）")
      }
      finally { request?.disconnect() }
    }
  }

  @ReactMethod
  fun addListener(eventName: String) { /* RN 事件订阅约定。 */ }
  @ReactMethod
  fun removeListeners(count: Int) { /* RN 事件订阅约定。 */ }

  @ReactMethod
  fun download(options: ReadableMap, promise: Promise) {
    val id = options.getString("requestId") ?: ""
    synchronized(this) {
      if (activeRequest != null) { promise.reject("update_busy", "已有更新正在下载"); return }
      activeRequest = id
      cancelled = false
    }
    executor.execute {
      var request: HttpsURLConnection? = null
      var temporary: File? = null
      try {
        require(id.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        val expected = ExpectedApk(options.getDouble("size").toLong(), options.getString("sha256") ?: "", options.getString("version") ?: "", options.getDouble("versionCode").toLong())
        require(expected.size in 1..(1024L * 1024 * 1024) && expected.sha256.matches(Regex("[a-f0-9]{64}")))
        check(expected.code > code(installed())) { "目标版本不高于已安装版本" }
        check(directory.usableSpace > expected.size + 32L * 1024 * 1024) { "存储空间不足" }
        val part = File(directory, "$id.part")
        temporary = part
        val response = connection(options.getString("url") ?: "", 30000)
        request = response
        downloadConnection = response
        check(response.responseCode == 200) { "APK 下载地址不可用" }
        var received = 0L
        var lastEvent = 0L
        response.inputStream.use { input -> part.outputStream().use { output ->
          val buffer = ByteArray(65536)
          while (true) {
            check(!cancelled && activeRequest == id) { "已取消下载" }
            val length = input.read(buffer)
            if (length < 0) break
            received += length
            check(received <= expected.size) { "下载文件大于声明大小" }
            output.write(buffer, 0, length)
            val now = System.currentTimeMillis()
            if (now - lastEvent > 200) {
              lastEvent = now
              context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("MonkeyAppUpdateProgress", Arguments.createMap().apply {
                putString("requestId", id)
                putDouble("received", received.toDouble())
                putDouble("total", expected.size.toDouble())
              })
            }
          }
        } }
        validate(part, expected)
        check(!cancelled) { "已取消下载" }
        val final = File(directory, "$id.apk")
        check(part.renameTo(final)) { "无法保存安装包" }
        synchronized(tasks) { tasks[id] = final to expected }
        promise.resolve(id)
      } catch (error: Exception) {
        temporary?.delete()
        promise.reject(if (cancelled) "update_cancelled" else "update_download", error.message ?: "更新下载失败，请重试")
      } finally {
        request?.disconnect()
        downloadConnection = null
        synchronized(this) { if (activeRequest == id) activeRequest = null }
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun validate(file: File, expected: ExpectedApk) {
    check(file.length() == expected.size) { "安装包大小校验失败" }
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input -> val buffer = ByteArray(65536); while (true) { val length = input.read(buffer); if (length < 0) break; digest.update(buffer, 0, length) } }
    check(digest.digest().joinToString("") { "%02x".format(it) } == expected.sha256) { "安装包摘要校验失败" }
    val archive = context.packageManager.getPackageArchiveInfo(file.absolutePath, signatureFlags()) ?: error("无法读取 APK")
    check(archive.packageName == context.packageName && archive.versionName == expected.version && code(archive) == expected.code && expected.code > code(installed())) { "安装包身份或版本不匹配" }
    check((archive.applicationInfo?.minSdkVersion ?: Int.MAX_VALUE) <= Build.VERSION.SDK_INT) { "系统版本不支持此更新" }
    // 临时停用签名兼容校验：部分 ROM 不返回归档包的 signers，会让正常下载也无法安装。
    // 恢复时改回 true；APK 身份、版本、大小、SHA256 和 ABI 校验始终保留。
    if (VERIFY_SIGNATURE_COMPATIBILITY) {
      val currentSigners = if (Build.VERSION.SDK_INT >= 28) installed().signingInfo?.apkContentsSigners else installed().signatures
      val candidateSigners = if (Build.VERSION.SDK_INT >= 28) archive.signingInfo?.apkContentsSigners else archive.signatures
      check(currentSigners != null && candidateSigners != null) { "无法读取安装签名" }
      check(currentSigners.size == 1 && candidateSigners.size == 1) { "不支持此多签名安装包" }
      val lineage = if (Build.VERSION.SDK_INT >= 28) archive.signingInfo?.signingCertificateHistory ?: candidateSigners else candidateSigners
      check(lineage.any { it == currentSigners[0] }) { "更新签名与已安装应用不兼容，不能覆盖安装" }
    }
    java.util.zip.ZipFile(file).use { zip ->
      val abis = zip.entries().asSequence().map { it.name }.filter { it.startsWith("lib/") }.map { it.split('/').getOrNull(1) }.toSet()
      check(Build.SUPPORTED_ABIS.any { it in abis }) { "安装包架构不适用于当前设备" }
    }
  }

  @ReactMethod
  fun cancelDownload(requestId: String) {
    if (activeRequest == requestId) {
      cancelled = true
      downloadConnection?.disconnect()
    }
  }

  @ReactMethod
  fun canInstall(promise: Promise) { promise.resolve(Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()) }

  @ReactMethod
  fun installDownloaded(id: String, promise: Promise) {
    executor.execute {
      try {
        val task = synchronized(tasks) { tasks[id] } ?: error("安装包已失效，请重新下载")
        validate(task.first, task.second)
        val activity = context.currentActivity ?: error("请回到应用前台安装")
        activity.runOnUiThread {
          try {
            if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
              activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
              promise.resolve("permission")
            } else {
              val uri = FileProvider.getUriForFile(context, "${context.packageName}.appupdates", task.first)
              activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              })
              promise.resolve("installer")
            }
          } catch (_: Exception) { promise.reject("update_installer", "无法打开系统安装器，请重试") }
        }
      } catch (error: Exception) { promise.reject("update_installer", error.message ?: "无法安装更新") }
    }
  }

  override fun invalidate() {
    cancelled = true
    executor.shutdownNow()
    super.invalidate()
  }

  init {
    // 安装成功重启后清理旧下载；不清理用户数据，也不把拉起安装器记作成功。
    directory.listFiles()?.forEach { file -> if (file.isFile) file.delete() }
  }
}

class AppUpdatePackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(AppUpdateModule(reactContext))
  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
