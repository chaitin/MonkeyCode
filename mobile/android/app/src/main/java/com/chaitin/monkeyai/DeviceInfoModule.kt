package com.chaitin.monkeyai

import android.os.Build
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule

/**
 * 设备信息（仅 Android 侧）。
 *
 * 客户端信息上报需要 real 的 CPU 架构与机型：服务端 `/api/v1/endpoints/{machine}`
 * 把 arch 当必填（`internal/endpoint/register.go`），而 RN 的 Platform 常量里
 * 没有 ABI —— 只能问 Android 自己。机型同理：Platform.constants 里的 Model
 * 是 `MEIZU 18`，拼出来会重复品牌。
 *
 * 与鸿蒙的 MonkeyDeviceInfo 保持同一组字段，JS 侧 src/lib/client-info.ts 统一消费。
 * 全部只读常量，不涉及权限，也不会失败（Build.* 一定是可用的）。
 */
class DeviceInfoModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

  override fun getName() = "MonkeyDeviceInfo"

  /**
   * 供 JS 侧 getConstants() 直接取用。
   *
   * 用常量而不是 @ReactMethod：这些值启动后不会变，一次性下发即可。
   */
  override fun getConstants(): Map<String, Any> {
    // SUPPORTED_ABIS 的第一个是本机首选 ABI，例如 arm64-v8a / x86_64
    val abi = Build.SUPPORTED_ABIS.firstOrNull() ?: ""
    val manufacturer = Build.MANUFACTURER.orEmpty().trim()
    val model = Build.MODEL.orEmpty().trim()
    return mapOf(
        "arch" to abi,
        "devBuild" to BuildConfig.DEV_BUILD,
        "manufacturer" to manufacturer,
        "model" to model,
        // 型号本身常已带品牌（Pixel 7 / Mi 11），重复拼会变成 Pixel Pixel 7
        "deviceName" to when {
          model.isEmpty() -> manufacturer
          manufacturer.isEmpty() -> model
          model.lowercase().startsWith(manufacturer.lowercase()) -> model
          else -> "$manufacturer $model"
        },
        "osVersion" to Build.VERSION.RELEASE.orEmpty(),
        "sdkVersion" to Build.VERSION.SDK_INT.toString()
    )
  }
}
