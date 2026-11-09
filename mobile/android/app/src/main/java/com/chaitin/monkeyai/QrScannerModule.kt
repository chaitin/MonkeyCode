package com.chaitin.monkeyai

import android.Manifest
import android.graphics.BitmapFactory
import android.util.Base64
import android.content.pm.PackageManager
import android.util.Size
import androidx.activity.ComponentActivity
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
 * 只暴露 scan()：拉起一个全屏 dialog 显示预览，识别到第一个二维码就关掉并回传原文。
 * 界面由原生画，JS 只拿到字符串 —— 这样三端共用同一套配对流程。
 */
class QrScannerModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {

  private val scanning = AtomicBoolean(false)
  private var dialog: android.app.Dialog? = null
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
    val previewView = PreviewView(activity)
    val dialog = android.app.Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
    dialog.setContentView(previewView)
    dialog.setCancelable(true)
    dialog.setOnCancelListener { finish(promise, null) }
    this.dialog = dialog
    dialog.show()

    val providerFuture = ProcessCameraProvider.getInstance(activity)
    providerFuture.addListener({
      try {
        val provider = providerFuture.get()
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
        provider.unbindAll()
        provider.bindToLifecycle(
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

  /** 收尾只做一次：先关 dialog，再回传。value 与 error 互斥。 */
  private fun finish(promise: Promise, value: String?, error: String? = null) {
    val current = dialog
    dialog = null
    if (current != null && current.isShowing) current.dismiss()
    scanning.set(false)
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
    dialog?.dismiss()
    dialog = null
  }
}
