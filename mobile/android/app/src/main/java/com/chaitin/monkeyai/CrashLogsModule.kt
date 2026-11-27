package com.chaitin.monkeyai

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.ClipData
import android.content.Intent
import android.os.Build
import androidx.core.content.FileProvider
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

internal object CrashLogs {
  private lateinit var application: Application
  lateinit var store: CrashArchiveStore
    private set
  val worker = Executors.newSingleThreadExecutor()

  fun start(app: Application) {
    application = app
    store = CrashArchiveStore(File(app.filesDir, "crash-logs"))
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        // 不保存 Throwable.message，业务错误消息可能包含用户数据。
        val frames = generateSequence(error) { it.cause }.take(5).joinToString("\n") {
          it.javaClass.name + "\n" + it.stackTrace.take(100).joinToString("\n")
        }
        capture("android-exception", frames)
        // 运行日志里也留一条：崩溃 ZIP 只能说明「崩了」，时间线要靠在日志里定位前因
        AppLogs.emit(
          "app.crash", "error",
          mapOf("kind" to "android-exception", "fatal" to true),
        )
      } catch (_: Throwable) {
        // 采集失败也不能阻断系统原有的崩溃流程。
      } finally {
        if (previous != null) previous.uncaughtException(thread, error)
        else {
          android.os.Process.killProcess(android.os.Process.myPid())
          kotlin.system.exitProcess(10)
        }
      }
    }
    worker.execute {
      runCatching { collectExits() }
      runCatching { store.collect() }
    }
  }

  fun capture(kind: String, stack: String, timestamp: Long = System.currentTimeMillis()) {
    val info = application.packageManager.getPackageInfo(application.packageName, 0)
    store.capture(JSONObject().apply {
      put("schemaVersion", 1)
      put("platform", "android")
      put("kind", kind)
      put("timestamp", timestamp)
      put("version", info.versionName)
      put("build", if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode)
      put("osVersion", Build.VERSION.RELEASE)
      put("model", Build.MODEL)
      put("stack", stack.take(200_000))
    }.toString(), timestamp)
  }

  private fun collectExits() {
    if (Build.VERSION.SDK_INT < 30) return
    val preferences = application.getSharedPreferences("crash-log-exits", 0)
    if (!preferences.contains("since")) {
      // 首次安装采集器不回收历史安装留下的退出信息。
      preferences.edit().putLong("since", System.currentTimeMillis()).commit()
      return
    }
    val since = preferences.getLong("since", 0)
    val manager = application.getSystemService(ActivityManager::class.java)
    var latest = since
    manager.getHistoricalProcessExitReasons(application.packageName, 0, 10)
      .filter { it.timestamp > since }.sortedBy { it.timestamp }.forEach { exit ->
        if (exit.reason == ApplicationExitInfo.REASON_CRASH ||
          exit.reason == ApplicationExitInfo.REASON_CRASH_NATIVE ||
          exit.reason == ApplicationExitInfo.REASON_ANR) {
          // 不复制进程内存、logcat 或系统 trace 正文，避免夹带业务数据。
          capture("android-exit", "reason=${exit.reason}; status=${exit.status}; importance=${exit.importance}", exit.timestamp)
          val kind = when (exit.reason) {
            ApplicationExitInfo.REASON_ANR -> "anr"
            ApplicationExitInfo.REASON_CRASH_NATIVE -> "java-crash"
            else -> "exception"
          }
          AppLogs.emit(
            "app.crash", "error",
            mapOf(
              "kind" to kind,
              "fatal" to true,
              "importance" to exit.importance,
              "timestamp" to exit.timestamp,
            ),
          )
        }
        latest = maxOf(latest, exit.timestamp)
      }
    preferences.edit().putLong("since", latest).commit()
  }
}

class CrashLogsModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "MonkeyCrashLogs"

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun captureJS(stack: String, fatal: Boolean): Boolean =
    runCatching { CrashLogs.capture(if (fatal) "js-fatal" else "js-error", stack); true }.getOrDefault(false)

  @ReactMethod fun list(promise: Promise) {
    CrashLogs.worker.execute {
      try {
        val result = Arguments.createArray()
        CrashLogs.store.collect().forEach { file ->
          result.pushMap(Arguments.createMap().apply {
            putString("name", file.name)
            putDouble("size", file.length().toDouble())
            putDouble("timestamp", file.lastModified().toDouble())
          })
        }
        promise.resolve(result)
      } catch (error: Exception) { promise.reject("crash_list_failed", "无法读取崩溃日志", error) }
    }
  }

  @ReactMethod fun share(name: String, promise: Promise) {
    context.runOnUiQueueThread {
      try {
        val activity = context.currentActivity ?: error("没有可用页面")
        val file = CrashLogs.store.archive(name)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.crashlogs", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
          type = "application/zip"
          putExtra(Intent.EXTRA_STREAM, uri)
          clipData = ClipData.newRawUri("崩溃日志", uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(intent, "分享崩溃日志"))
        promise.resolve(null)
      } catch (error: Exception) { promise.reject("crash_share_failed", "无法分享崩溃日志", error) }
    }
  }
}

// 独立组件名避免系统分享面板将 crashlogs 的 URI 交给更新包的 provider。
class CrashLogFileProvider : FileProvider()

class CrashLogsPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(CrashLogsModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
