package com.chaitin.monkeyai

import android.os.Build
import androidx.core.view.WindowCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * 系统栏外观。
 *
 * 开启 edge-to-edge 后导航栏是透明的，图标颜色由 windowLightNavigationBar 决定。
 * 主题里只能设一个静态值，而我们的页面有两种底色：
 * 深色渐变的登录页要浅色图标，其余白底页面要深色图标。
 *
 * RN 的 StatusBar 只覆盖状态栏，没有导航栏的接口，所以这里补一个最小模块。
 * 不做别的：只切换导航栏图标的明暗。
 */
class SystemBarsModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

  override fun getName() = "SystemBars"

  /**
   * @param lightIcons true = 浅色图标（用于深色背景页）
   *
   * 必须在 UI 线程改 window，否则会抛异常。
   * currentActivity 为空（App 已退到后台）时静默返回：
   * 这时改不动也不影响什么，下次切页会再设一次。
   */
  @ReactMethod
  fun setNavigationBarLightIcons(lightIcons: Boolean) {
    // reactApplicationContext.currentActivity 而不是模块自带的 currentActivity：
    // 后者在 RN 0.84 的 ReactContextBaseJavaModule 上已不是可直接引用的属性。
    val activity = reactApplicationContext.currentActivity ?: return
    UiThreadUtil.runOnUiThread {
      val window = activity.window
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      controller.isAppearanceLightNavigationBars = !lightIcons
      // 关掉系统的对比底色：深色页底部会多出一条浅色圆角横条，
      // 那条不是我们画的，只能用这个开关去掉。API 29 以下没有这个属性。
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isNavigationBarContrastEnforced = false
      }
    }
  }
}
