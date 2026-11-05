package com.chaitin.monkeyai

import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

/** Each Fabric Surface follows its own IME insets, including after a page is shown again. */
internal class NativePageContainer(context: Context) : FrameLayout(context) {
  private var imeBottom = 0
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
    imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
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
    val required = remainingImeInset(imeBottom, containerBottom, windowBottom, height)
    if (paddingBottom != required) setPadding(paddingLeft, paddingTop, paddingRight, required)
  }
}
