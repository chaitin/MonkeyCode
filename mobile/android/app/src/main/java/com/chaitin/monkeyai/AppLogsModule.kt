package com.chaitin.monkeyai

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.PowerManager
import androidx.core.content.FileProvider
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.uimanager.ViewManager
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * [INPUT]: 依赖 Application 生命周期回调、ApplicationExitInfo、NetworkCallback 与 PowerManager。
 * [OUTPUT]: 实时落运行日志，并在启动时补记上次退出原因。
 * [POS]: 原生侧运行日志的唯一入口；JS 通过 MonkeyAppLogs 追加。
 * [PROTOCOL]: 事件与字段见 docs/APP-LOGGING.md；原生只产出
 *   app.start / app.exit.summary / app.crash / sys.* 这几类，不写前台事件（由 JS 负责）。
 */
internal object AppLogs {
  private const val PREFS = "app-log-launch"
  private const val KEY_LAUNCH = "launch"

  lateinit var application: Application
    private set
  lateinit var store: AppLogStore
    private set

  val launchId: String = "l-" + UUID.randomUUID().toString().replace("-", "").take(12)
  private val startedAt = System.currentTimeMillis()
  private var current: File? = null
  private var appVersion = "unknown"
  private var build = "0"
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null

  fun start(app: Application) {
    application = app
    store = AppLogStore(File(app.filesDir, "app-logs"))
    readVersion()
    current = store.current(launchId, startedAt)
    store.trim()

    val lastExit = classifyPreviousLaunch()
    emit(
      "app.start", "info",
      mapOf(
        "cold" to true,
        "last_exit" to lastExit,
        "process_start_ms" to startedAt,
        "build" to build,
      ),
    )
    if (lastExit == "crash" || lastExit == "anr" || lastExit == "killed") {
      emit("app.exit.summary", "warn", mapOf("reason" to lastExit, "timestamp" to startedAt))
    }
    saveLaunch(lastExit)

    registerMemoryPressure()
    registerNetwork()
    registerThermal()
  }

  private fun readVersion() {
    runCatching {
      val info = application.packageManager.getPackageInfo(application.packageName, 0)
      appVersion = info.versionName ?: "unknown"
      build = if (Build.VERSION.SDK_INT >= 28) {
        info.longVersionCode.toString()
      } else {
        @Suppress("DEPRECATION") info.versionCode.toString()
      }
    }
  }

  /**
   * 判定上次启动是怎么结束的。
   *
   * 不依赖 onTerminate：真实退出时它基本不执行。改用「启动时写下 launch 记录，
   * 下次启动发现记录还在」判断上次没有正常收尾，再尽量用 ApplicationExitInfo
   * 归类到底是被杀、崩溃还是 ANR；判不出来就是 unknown，不猜。
   */
  private fun classifyPreviousLaunch(): String {
    val preferences = application.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val raw = preferences.getString(KEY_LAUNCH, null) ?: return "first_run"
    val previous = runCatching { JSONObject(raw) }.getOrNull() ?: return "unknown"
    val previousLaunchedAt = previous.optLong("started_at", 0L)
    if (previousLaunchedAt <= 0L) return "unknown"
    val reason = exitReasonSince(previousLaunchedAt)
    return reason ?: "unknown"
  }

  private fun exitReasonSince(since: Long): String? {
    if (Build.VERSION.SDK_INT < 30) return null
    return runCatching {
      val manager = application.getSystemService(ActivityManager::class.java)
      manager.getHistoricalProcessExitReasons(application.packageName, 0, 10)
        .filter { it.timestamp > since }
        .maxByOrNull { it.timestamp }
        ?.let { exit ->
          when (exit.reason) {
            ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash"
            ApplicationExitInfo.REASON_ANR -> "anr"
            ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_USER_REQUESTED,
            ApplicationExitInfo.REASON_OTHER -> "killed"
            else -> null
          }
        }
    }.getOrNull()
  }

  /** 写下本次 launch 记录；不标记结束，靠下次启动判断有没有正常收尾。 */
  private fun saveLaunch(lastExit: String) {
    runCatching {
      application.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        .putString(
          KEY_LAUNCH,
          JSONObject().apply {
            put("launch_id", launchId)
            put("started_at", startedAt)
            put("version", appVersion)
            put("last_exit", lastExit)
          }.toString(),
        )
        .commit()
    }
  }

  fun append(lines: String): Boolean {
    val file = current ?: store.current(launchId, startedAt).also { current = it }
    return store.append(file, lines, AppLogStore.MAX_BYTES)
  }

  fun currentName(): String =
    (current ?: store.current(launchId, startedAt).also { current = it }).name

  /** 写一条原生事件；字段只允许标量，且不含用户内容。 */
  fun emit(event: String, level: String, fields: Map<String, Any?>) {
    runCatching {
      val row = JSONObject()
      row.put("ts", System.currentTimeMillis())
      row.put("event", event)
      row.put("level", level)
      row.put("scope", "native")
      row.put("launch_id", launchId)
      row.put("platform", "android")
      row.put("os_version", Build.VERSION.RELEASE ?: "unknown")
      row.put("app_version", appVersion)
      row.put("build", build)
      for ((key, value) in fields) {
        if (value != null) row.put(key, value)
      }
      append(row.toString())
    }
  }

  /* ---------------- 系统信号 ---------------- */

  private fun registerMemoryPressure() {
    application.registerComponentCallbacks(object : android.content.ComponentCallbacks2 {
      override fun onTrimMemory(level: Int) {
        val info = ActivityManager.MemoryInfo()
        runCatching {
          application.getSystemService(ActivityManager::class.java)?.getMemoryInfo(info)
        }
        emit(
          "sys.memory.pressure", "warn",
          mapOf(
            "level" to level,
            "level_name" to trimLevelName(level),
            "avail_mb" to (info.availMem / (1024 * 1024)),
            "low" to info.lowMemory,
          ),
        )
      }

      override fun onConfigurationChanged(newConfig: android.content.res.Configuration) = Unit
      override fun onLowMemory() = Unit
    })
  }

  private fun trimLevelName(level: Int): String = when {
    level >= android.content.ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> "complete"
    level >= android.content.ComponentCallbacks2.TRIM_MEMORY_MODERATE -> "moderate"
    level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> "running_critical"
    level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW -> "running_low"
    level >= android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> "background"
    else -> "running"
  }

  private fun registerNetwork() {
    runCatching {
      val manager = application.getSystemService(ConnectivityManager::class.java) ?: return
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = reportNetwork(manager)
        override fun onLost(network: Network) = reportNetwork(manager)
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
          reportNetwork(manager)
      }
      networkCallback = callback
      manager.registerDefaultNetworkCallback(callback)
    }
  }

  private fun reportNetwork(manager: ConnectivityManager) {
    val caps = manager.activeNetwork?.let { manager.getNetworkCapabilities(it) }
    val type = when {
      caps == null -> "none"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
      else -> "other"
    }
    emit(
      "sys.network.change", "info",
      mapOf(
        "type" to type,
        "metered" to (caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == false),
        "vpn" to (caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true),
      ),
    )
  }

  private fun registerThermal() {
    if (Build.VERSION.SDK_INT < 29) return
    runCatching {
      val power = application.getSystemService(PowerManager::class.java) ?: return
      val listener = PowerManager.OnThermalStatusChangedListener { status ->
        emit(
          "sys.thermal", "info",
          mapOf(
            "state" to thermalName(status),
            "low_power" to power.isPowerSaveMode,
          ),
        )
      }
      thermalListener = listener
      power.addThermalStatusListener(listener)
    }
  }

  private fun thermalName(status: Int): String = when (status) {
    PowerManager.THERMAL_STATUS_NONE, PowerManager.THERMAL_STATUS_LIGHT -> "nominal"
    PowerManager.THERMAL_STATUS_MODERATE -> "fair"
    PowerManager.THERMAL_STATUS_SEVERE -> "serious"
    PowerManager.THERMAL_STATUS_CRITICAL, PowerManager.THERMAL_STATUS_EMERGENCY,
    PowerManager.THERMAL_STATUS_SHUTDOWN -> "critical"
    else -> "unknown"
  }
}

class AppLogsModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {

  override fun getName() = "MonkeyAppLogs"

  override fun getConstants(): Map<String, Any> = mapOf("launchId" to AppLogs.launchId)

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun append(line: String): Boolean = runCatching { AppLogs.append(line) }.getOrDefault(false)

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun currentFile(): String = runCatching { AppLogs.currentName() }.getOrDefault("")

  @ReactMethod
  fun list(promise: Promise) {
    try {
      val result = Arguments.createArray()
      AppLogs.store.trim()
      AppLogs.store.list().forEach { file ->
        result.pushMap(
          Arguments.createMap().apply {
            putString("name", file.name)
            putDouble("size", file.length().toDouble())
            putDouble("timestamp", file.lastModified().toDouble())
          },
        )
      }
      promise.resolve(result)
    } catch (error: Exception) {
      promise.reject("app_log_list_failed", "无法读取运行日志", error)
    }
  }

  @ReactMethod
  fun share(name: String, promise: Promise) {
    context.runOnUiQueueThread {
      try {
        val activity = context.currentActivity ?: error("没有可用页面")
        val source = AppLogs.store.archive(name)
        val target = File(context.cacheDir, "app-log-exports").apply { mkdirs() }
          .resolve(AppLogs.store.archiveNameFor(name))
        ZipOutputStream(target.outputStream()).use { zip ->
          zip.putNextEntry(ZipEntry("app.log"))
          source.inputStream().use { it.copyTo(zip) }
          zip.closeEntry()
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.applogs", target)
        val intent = Intent(Intent.ACTION_SEND).apply {
          type = "application/zip"
          putExtra(Intent.EXTRA_STREAM, uri)
          clipData = ClipData.newRawUri("APP 运行数据", uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(intent, "分享 APP 运行数据"))
        promise.resolve(null)
      } catch (error: Exception) {
        promise.reject("app_log_share_failed", "无法分享运行日志", error)
      }
    }
  }
}

class AppLogsPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
    listOf(AppLogsModule(context))

  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
