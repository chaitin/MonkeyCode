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
    UiThreadUtil.runOnUiThread { showScanner(activity, promise) }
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
    root.addView(
        close,
        FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.START,
        ),
    )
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

  /** 收尾只做一次：移除覆盖层、解绑相机，再回传。value 与 error 互斥。 */
  private fun finish(promise: Promise, value: String?, error: String? = null) {
    val current = overlay ?: return
    overlay = null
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
    backCallback?.remove()
    backCallback = null
    provider?.unbindAll()
    provider = null
  }
}
