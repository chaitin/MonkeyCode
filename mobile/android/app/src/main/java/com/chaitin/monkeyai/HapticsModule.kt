package com.chaitin.monkeyai

import android.os.Build
import android.view.HapticFeedbackConstants
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

/**
 * 触觉反馈。
 *
 * JS 侧的 `Vibration` 只能「震多久」，Android 真正的手感来自
 * HapticFeedbackConstants（按键、长按、确认、拒绝各有自己的波形）。
 * 这个模块只做一件事：把 JS 的语义档位映射到系统常量，然后交给
 * decorView.performHapticFeedback。
 *
 * 取值全部带版本判断：CONFIRM / REJECT 是 API 30 才有的，
 * 低版本退回到同力度的通用常量——宁可手感差一点，也不能崩。
 *
 * 拿不到 Activity（App 在后台）或系统不支持触觉反馈时静默返回：
 * 一次震动失败不该影响任何功能。
 */
class HapticsModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

  override fun getName() = "MonkeyHaptics"

  /**
   * @param kind light / medium / heavy / success / warning / error
   */
  @ReactMethod
  fun impact(kind: String) {
    val activity = reactApplicationContext.currentActivity ?: return
    UiThreadUtil.runOnUiThread {
      val view = activity.window?.decorView ?: return@runOnUiThread
      val constant = when (kind) {
        "light" -> HapticFeedbackConstants.VIRTUAL_KEY
        "medium" -> HapticFeedbackConstants.KEYBOARD_TAP
        "heavy" -> HapticFeedbackConstants.LONG_PRESS
        "success" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
          HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
        "warning", "error" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
          HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
        else -> HapticFeedbackConstants.VIRTUAL_KEY
      }
      view.performHapticFeedback(constant)
    }
  }
}
