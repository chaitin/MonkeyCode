package com.chaitin.monkeyai

import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Each Fabric Surface follows its own IME insets, including after a page is shown again.
 *
 * reserveNavigationInset：页面内容自己恒定让出系统导航区。此时容器只补键盘与
 * 导航区之差，避免 JS 在动画结束后再切一次底部安全区而导致位置回跳。
 */
internal class NativePageContainer(
  context: Context,
  private val reserveNavigationInset: Boolean = false,
) : FrameLayout(context) {
  private var imeBottom = 0
  private var navigationBottom = 0
  private val animations = mutableSetOf<WindowInsetsAnimationCompat>()
  private val location = IntArray(2)
  private val visibleFrame = Rect()

  init {
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      // onApply carries the final geometry before an IME animation begins.
      if (animations.isEmpty()) applyInsets(insets)
      insets
    }
    ViewCompat.setWindowInsetsAnimationCallback(this, object : WindowInsetsAnimationCompat.Callback(
      WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE
    ) {
      override fun onPrepare(animation: WindowInsetsAnimationCompat) {
        if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) animations.add(animation)
      }
      override fun onProgress(insets: WindowInsetsCompat, runningAnimations: MutableList<WindowInsetsAnimationCompat>): WindowInsetsCompat {
        applyInsets(insets)
        return insets
      }
      override fun onEnd(animation: WindowInsetsAnimationCompat) {
        animations.remove(animation)
        if (animations.isEmpty()) ViewCompat.getRootWindowInsets(this@NativePageContainer)?.let { applyInsets(it) }
      }
    })
    addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> updatePadding() }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.getRootWindowInsets(this)?.let { applyInsets(it) }
    ViewCompat.requestApplyInsets(this)
  }

  override fun onDetachedFromWindow() {
    animations.clear()
    super.onDetachedFromWindow()
  }

  private fun applyInsets(insets: WindowInsetsCompat) {
    /*
      API 29 及以下没有可靠的 IME inset / WindowInsetsAnimation，JS 侧用
      keyboardDidShow 的高度给整页让位；这里归零，避免两边重复加 padding。
    */
    imeBottom = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    } else {
      0
    }
    navigationBottom = if (reserveNavigationInset) {
      insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
    } else {
      0
    }
    updatePadding()
  }

  private fun updatePadding() {
    if (!isAttachedToWindow || height <= 0) return
    getLocationOnScreen(location)
    val containerBottom = location[1] + height
    val windowBottom = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      context.getSystemService(WindowManager::class.java).currentWindowMetrics.bounds.bottom
    } else {
      // Older resize-mode windows already stop at the visible keyboard boundary.
      getWindowVisibleDisplayFrame(visibleFrame)
      visibleFrame.bottom + imeBottom
    }
    val required = imePagePadding(
      remainingImeInset(imeBottom, containerBottom, windowBottom, height),
      navigationBottom,
    )
    if (paddingBottom != required) setPadding(paddingLeft, paddingTop, paddingRight, required)
  }
}
