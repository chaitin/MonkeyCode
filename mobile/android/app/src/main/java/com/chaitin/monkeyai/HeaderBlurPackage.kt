package com.chaitin.monkeyai

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.view.ViewGroup
import android.view.View
import android.view.ViewTreeObserver
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.util.ReactFindViewUtil
import eightbitlab.com.blurview.BlurView

/**
 * 真实背景模糊的原生视图，页头与底部 dock 共用。
 *
 * `fade` 决定底部那段渐隐蒙版：
 *  - true（页头）：模糊结果按 64dp 渐隐，列表能平滑地「冒出」页头下沿；
 *  - false（dock）：整块均匀模糊，由 RN 侧用圆角裁剪，不需要渐隐。
 *
 * 渐隐与模糊必须在同一次原生绘制里完成：套 MaskedView 的话，
 * 它的离屏层会把 RenderEffect 裁掉（页头那条注释记录过这个实测结论）。
 */
class HeaderBlurView(context: ThemedReactContext) : BlurView(context) {
  private val maskPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
  }

  /** true = 底部渐隐（页头）；false = 均匀模糊（dock / 编辑条）。 */
  var fade: Boolean = true
    set(value) {
      field = value
      invalidate()
    }

  /**
   * 渐隐带高度（dp）。
   *
   * 页头默认 64；双行固定标题只需要状态行下方一小条，会传更小的值。
   * 改值必须重建 shader，否则仍在用旧高度绘制。
   */
  var fadeHeightDp: Float = 64f
    set(value) {
      field = value
      rebuildMask()
      invalidate()
    }

  /** Bottom overlays fade in at the top; headers keep fading out at the bottom. */
  var fadeFromTop: Boolean = false
    set(value) {
      field = value
      rebuildMask()
      invalidate()
    }

  /** Drawer blur is driven by Reanimated; headers retain their existing 12dp radius. */
  var blurRadiusDp: Float = DEFAULT_BLUR_RADIUS
    set(value) {
      val radius = value.coerceIn(0.1f, 25f)
      if (field == radius) return
      field = radius
      setBlurRadius(radius)
      invalidate()
    }

  private var source: ViewGroup? = null
  var sourceNativeID: String = "header-blur-source"
  private val bindSource = object : ViewTreeObserver.OnPreDrawListener {
    override fun onPreDraw(): Boolean {
      var ancestor = parent as? View
      while (ancestor != null) {
        val target = ReactFindViewUtil.findView(ancestor, sourceNativeID) as? ViewGroup
        if (target != null) {
          source = target
          setupWith(target)
            // 染色交给 RN 侧，原生层只采样内容。
            // null 才会逐帧 eraseColor(TRANSPARENT)，透明 Drawable 的 SRC_OVER 不会清掉旧像素。
            .setFrameClearDrawable(null)
            .setBlurRadius(blurRadiusDp)
            .setOverlayColor(Color.TRANSPARENT)
          viewTreeObserver.removeOnPreDrawListener(this)
          break
        }
        ancestor = ancestor.parent as? View
      }
      return true
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    // 就近找本页内容层，不能采样包含标题文字及其它转场页面的整个窗口。
    if (source == null) viewTreeObserver.addOnPreDrawListener(bindSource)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(bindSource)
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    rebuildMask()
  }

  /** 渐隐只占所选边缘的 fadeHeightDp，其余区域保持完全不透明。 */
  private fun rebuildMask() {
    val fadePx = fadeHeightDp * resources.displayMetrics.density
    maskPaint.shader = LinearGradient(
      0f, if (fadeFromTop) 0f else (height - fadePx).coerceAtLeast(0f),
      0f, if (fadeFromTop) fadePx.coerceAtMost(height.toFloat()) else height.toFloat(),
      if (fadeFromTop)
        intArrayOf(Color.TRANSPARENT, 0x14000000, 0x80000000.toInt(), 0xEB000000.toInt(), Color.BLACK)
      else
        intArrayOf(Color.BLACK, 0xEB000000.toInt(), 0x80000000.toInt(), 0x14000000, Color.TRANSPARENT),
      floatArrayOf(0f, 0.2f, 0.5f, 0.8f, 1f), Shader.TileMode.CLAMP
    )
  }

  override fun draw(canvas: Canvas) {
    if (!fade) {
      // 均匀模糊：不做蒙版，整块都是同一个模糊强度
      super.draw(canvas)
      return
    }
    val layer = canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)
    super.draw(canvas)
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), maskPaint)
    canvas.restoreToCount(layer)
  }

  companion object {
    /**
     * 模糊半径（dp）。
     *
     * 12 是页头与 dock 折中的一档：再小糊不住文字，再大会把列表糊成一片色块，
     * 看不出「下面还有内容」。dock 的小字号标签在这个强度下最稳。
     */
    const val DEFAULT_BLUR_RADIUS = 12f
  }
}

class HeaderBlurManager : SimpleViewManager<HeaderBlurView>() {
  override fun getName() = "MonkeyHeaderBlur"

  override fun createViewInstance(context: ThemedReactContext) = HeaderBlurView(context)

  @ReactProp(name = "fade", defaultBoolean = true)
  fun setFade(view: HeaderBlurView, fade: Boolean) {
    view.fade = fade
  }

  @ReactProp(name = "blurRadius", defaultFloat = 12f)
  fun setBlurRadius(view: HeaderBlurView, value: Float) {
    view.blurRadiusDp = value
  }

  @ReactProp(name = "sourceNativeID")
  fun setSourceNativeID(view: HeaderBlurView, sourceNativeID: String?) {
    view.sourceNativeID = sourceNativeID ?: "header-blur-source"
  }

  @ReactProp(name = "fadeFromTop", defaultBoolean = false)
  fun setFadeFromTop(view: HeaderBlurView, value: Boolean) {
    view.fadeFromTop = value
  }

  @ReactProp(name = "fadeHeight", defaultFloat = 64f)
  fun setFadeHeight(view: HeaderBlurView, fadeHeight: Float) {
    view.fadeHeightDp = if (fadeHeight > 0f) fadeHeight else 64f
  }
}

class HeaderBlurPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = emptyList()
  override fun createViewManagers(context: ReactApplicationContext) = listOf(HeaderBlurManager())
}
