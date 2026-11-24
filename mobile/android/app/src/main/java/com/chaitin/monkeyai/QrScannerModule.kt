package com.chaitin.monkeyai

import android.Manifest
import android.graphics.BitmapFactory
import android.graphics.Color
import android.util.Base64
import android.content.pm.PackageManager
import android.util.Size
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 二维码扫描。
 *
 * 用 CameraX + ML Kit 的**内置模型**（com.google.mlkit:barcode-scanning），
 * 不走 play-services 版本：国内机型大多没有 GMS，那版会直接扫不出东西。
 *
 * 只暴露 scan()：在当前 Activity 上盖一层全屏预览，识别到第一个二维码就移除并回传原文。
 * 界面由原生画，JS 只拿到字符串 —— 这样三端共用同一套配对流程。
 */
class QrScannerModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {

  private val scanning = AtomicBoolean(false)
  private var overlay: FrameLayout? = null
  private var provider: ProcessCameraProvider? = null
  private var backCallback: OnBackPressedCallback? = null
  /** 正在等待结果的 scan()；cancel() 用它把 null 回给 JS。 */
  private var pendingPromise: Promise? = null
  // 按需创建、进程内复用：模块生命周期内可能多次扫码，
  // 在 onHostDestroy 里 shutdown 会让第二次扫码直接抛异常。
  private val executor by lazy { Executors.newSingleThreadExecutor() }

  init {
    context.addLifecycleEventListener(this)
  }

  override fun getName() = "MonkeyQrScanner"

  /** Static image decoding does not need an Activity or camera permission. */
  @ReactMethod
  fun decodeImage(base64: String, promise: Promise) {
    executor.execute {
      try {
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val options = BitmapFactory.Options().apply { inSampleSize = 1 }
        while (maxOf(bounds.outWidth, bounds.outHeight) / options.inSampleSize > 2048) {
          options.inSampleSize *= 2
        }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        if (bitmap == null) {
          promise.reject("decode_failed", "无法读取二维码图片")
          return@execute
        }
        val scanner = BarcodeScanning.getClient()
        scanner.process(InputImage.fromBitmap(bitmap, 0))
            .addOnSuccessListener { codes ->
              promise.resolve(codes.firstOrNull { it.format == Barcode.FORMAT_QR_CODE }?.rawValue)
            }
            .addOnFailureListener { error -> promise.reject("decode_failed", error) }
            .addOnCompleteListener { scanner.close(); bitmap.recycle() }
      } catch (error: Exception) {
        promise.reject("decode_failed", error)
      }
    }
  }

  @ReactMethod
  fun scan(promise: Promise) {
    if (!scanning.compareAndSet(false, true)) {
      promise.reject("scan_busy", "已有扫码在进行")
      return
    }
    val activity = context.currentActivity as? ComponentActivity
    if (activity == null) {
      scanning.set(false)
      promise.reject("unavailable", "当前没有可用的 Activity")
      return
    }
    if (ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) !=
        PackageManager.PERMISSION_GRANTED) {
      scanning.set(false)
      promise.reject("camera_denied", "没有相机权限")
      return
    }
    pendingPromise = promise
    UiThreadUtil.runOnUiThread { showScanner(activity, promise) }
  }

  /**
   * 从 JS 关闭扫码界面，等同点「取消」。
   *
   * Android 的物理返回键到不了这里的 OnBackPressedCallback：Bridgeless 下
   * ReactHostImpl.onBackPressed() 直接把 hardwareBackPress 发给 JS 并返回 true，
   * dispatcher 上的回调根本没有机会执行。所以返回键由 JS 的 BackHandler 处理，
   * 认出「正在扫码」后调用本方法关掉覆盖层。
   */
  @ReactMethod
  fun cancel() {
    UiThreadUtil.runOnUiThread {
      val promise = pendingPromise ?: return@runOnUiThread
      finish(promise, null)
    }
  }

  private fun showScanner(activity: ComponentActivity, promise: Promise) {
    val previewView = PreviewView(activity).apply {
      implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    }
    /*
      不用 Dialog：Android 10 上 Dialog 的窗口和相机 Surface 退场时，
      会把宿主 Activity 的 Surface 一起 abandon，扫码回来只剩黑屏。
      改成当前 Activity 内容区上的覆盖层，结束时只 remove 这个 View，
      主页面 Surface 从头到尾不参与销毁。
    */
    val root = FrameLayout(activity).apply {
      setBackgroundColor(Color.BLACK)
      isClickable = true
    }
    root.addView(
        previewView,
        FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT,
        ),
    )
    val close = TextView(activity).apply {
      text = "取消"
      setTextColor(Color.WHITE)
      textSize = 18f
      setPadding(48, 48, 48, 48)
      setOnClickListener { finish(promise, null) }
    }
    val density = activity.resources.displayMetrics.density
    /*
      「取消」要躲开状态栏。

      窗口是 edge-to-edge（MainActivity 关了 decorFitsSystemWindows），
      覆盖层铺到顶部时按钮会压在时间和信号图标上。预览仍然铺满整屏，
      只有按钮按状态栏与刘海的高度往下让，并留出一档左边距。

      insets 直接读窗口的 rootWindowInsets：React 的根视图会先把系统栏
      insets 消费掉，挂在覆盖层上的 OnApplyWindowInsetsListener 只会拿到
      已经扣过的 0，按钮仍停在状态栏上（真机实测）。
    */
    val closeBaseLeft = (12 * density).toInt()
    val closeBaseTop = (4 * density).toInt()
    val closeParams = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.WRAP_CONTENT,
        FrameLayout.LayoutParams.WRAP_CONTENT,
        Gravity.TOP or Gravity.START,
    ).apply {
      leftMargin = closeBaseLeft
      topMargin = closeBaseTop + statusBarHeight(activity)
    }
    root.addView(close, closeParams)
    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      val bars = insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      applyCloseMargins(close, closeParams, closeBaseLeft, closeBaseTop, bars)
      insets
    }
    val content = activity.findViewById<ViewGroup>(android.R.id.content)
    content.addView(
        root,
        ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        ),
    )
    overlay = root
    val back = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        finish(promise, null)
      }
    }
    activity.onBackPressedDispatcher.addCallback(activity, back)
    backCallback = back

    val providerFuture = ProcessCameraProvider.getInstance(activity)
    providerFuture.addListener({
      // 用户在相机就绪前就取消了：不要再绑定预览。
      if (overlay !== root) return@addListener
      try {
        val cameraProvider = providerFuture.get()
        provider = cameraProvider
        val preview = Preview.Builder().build().also {
          it.setSurfaceProvider(previewView.surfaceProvider)
        }
        val analysis = ImageAnalysis.Builder()
            .setTargetResolution(Size(1280, 720))
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
        val scanner = BarcodeScanning.getClient()
        analysis.setAnalyzer(executor) { image ->
          decode(scanner, image) { value ->
            if (value != null && scanning.compareAndSet(true, false)) {
              scanner.close()
              UiThreadUtil.runOnUiThread { finish(promise, value) }
            }
          }
        }
        cameraProvider.unbindAll()
        cameraProvider.bindToLifecycle(
            activity,
            CameraSelector.DEFAULT_BACK_CAMERA,
            preview,
            analysis,
        )
      } catch (error: Exception) {
        finish(promise, null, "camera_failed")
      }
    }, ContextCompat.getMainExecutor(activity))
  }

  private fun decode(
      scanner: com.google.mlkit.vision.barcode.BarcodeScanner,
      image: ImageProxy,
      onResult: (String?) -> Unit,
  ) {
    val media = image.image
    if (media == null) {
      image.close()
      onResult(null)
      return
    }
    val input = InputImage.fromMediaImage(media, image.imageInfo.rotationDegrees)
    scanner.process(input)
        .addOnSuccessListener { codes ->
          val value = codes.firstOrNull { it.format == Barcode.FORMAT_QR_CODE }?.rawValue
          image.close()
          onResult(value)
        }
        .addOnFailureListener {
          image.close()
          onResult(null)
        }
  }

  /**
   * 状态栏高度（px）。
   *
   * 覆盖层出现时窗口的 rootWindowInsets 未必已经派发到我们这一层
   * （React 根视图会先消费），所以先按系统资源兜底，再在 insets 回调里纠正。
   */
  private fun statusBarHeight(activity: ComponentActivity): Int {
    val id = activity.resources.getIdentifier(
        "status_bar_height", "dimen", "android",
    )
    if (id > 0) {
      val fromResource = activity.resources.getDimensionPixelSize(id)
      if (fromResource > 0) return fromResource
    }
    val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
    return insets?.getInsets(WindowInsetsCompat.Type.statusBars())?.top ?: 0
  }

  /** 把状态栏与刘海让给「取消」，预览层不受影响。 */
  private fun applyCloseMargins(
      close: TextView,
      params: FrameLayout.LayoutParams,
      baseLeft: Int,
      baseTop: Int,
      bars: Insets,
  ) {
    val left = baseLeft + bars.left
    val top = baseTop + bars.top
    if (params.leftMargin == left && params.topMargin == top) return
    params.leftMargin = left
    params.topMargin = top
    close.layoutParams = params
  }

  /** 收尾只做一次：移除覆盖层、解绑相机，再回传。value 与 error 互斥。 */  private fun finish(promise: Promise, value: String?, error: String? = null) {
    val current = overlay ?: return
    overlay = null
    pendingPromise = null
    backCallback?.remove()
    backCallback = null
    scanning.set(false)
    provider?.unbindAll()
    provider = null
    (current.parent as? ViewGroup)?.removeView(current)
    UiThreadUtil.runOnUiThread {
      when {
        error != null -> promise.reject(error, "扫码失败")
        value == null -> promise.resolve(null)
        else -> promise.resolve(value)
      }
    }
  }

  override fun onHostResume() = Unit
  override fun onHostPause() = Unit

  override fun onHostDestroy() {
    overlay?.let { (it.parent as? ViewGroup)?.removeView(it) }
    overlay = null
    pendingPromise = null
    backCallback?.remove()
    backCallback = null
    provider?.unbindAll()
    provider = null
  }
}
