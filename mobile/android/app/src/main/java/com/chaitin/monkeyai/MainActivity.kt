package com.chaitin.monkeyai

import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.view.ViewConfiguration
import androidx.core.view.WindowCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {
  private val horizontalDragGuard by lazy {
    HorizontalDragLongPressGuard(ViewConfiguration.get(this).scaledTouchSlop.toFloat())
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    horizontalDragGuard.observe(window.decorView, event)
    return super.dispatchTouchEvent(event)
  }

  // screens 原生 Fragment 不从旧 Activity 状态恢复，避免重建后引用旧 React 树。
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    /*
      底部系统导航栏必须是透明的。

      页面内容一直铺到屏幕底（App 根容器只让键盘），导航栏若带底色，
      它下面就成了一条不透明色带，列表滚到那里被硬切。
      这里在首帧前就把底色写成透明，并关掉系统的对比蒙层：
      后者会在浅色内容上自动垫一层灰，表现同样是「导航空条」。
    */
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    WindowCompat.setDecorFitsSystemWindows(window, false)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "MonkeyAI"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
