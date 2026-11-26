package com.chaitin.monkeyai

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.PorterDuff
import android.os.Build
import android.transition.Fade
import android.view.Gravity
import android.view.ActionMode
import android.view.GestureDetector
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.Window
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.TextView
import android.view.inputmethod.InputMethodManager
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.Event
import com.facebook.react.views.view.ReactViewGroup
import com.facebook.react.views.view.ReactViewManager

/** Reuse the system text-selection toolbar, anchored to the title. */
private class TitleMenuView(val reactContext: ThemedReactContext) : ReactViewGroup(reactContext) {
  private var titleActionMode: ActionMode? = null
  private var dismissalWindow: Window? = null
  private var previousWindowCallback: Window.Callback? = null
  private var dismissalCallback: Window.Callback? = null
  var menuKey = ""
    set(value) {
      if (field != value) {
        cancelTouch()
        titleActionMode?.finish()
      }
      field = value
    }

  // ReactViewGroup consumes touches without View.onTouchEvent. Android's detector
  // supplies the native long-press timeout, touch slop and cancellation handling.
  private val detector = GestureDetector(reactContext, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(event: MotionEvent) = true
    override fun onLongPress(event: MotionEvent) {
      if (isAttachedToWindow && isShown) performLongClick()
    }
  })

  init {
    setOnLongClickListener {
      val key = menuKey
      titleActionMode?.finish()
      titleActionMode = startActionMode(object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
          menu.add(0, 1, 0, "复制").setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
          menu.add(0, 2, 1, "修改标题").setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
          return true
        }
        override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
          val action = when (item.itemId) {
            1 -> "copy"
            2 -> "rename"
            else -> return false
          }
          if (menuKey == key) {
            UIManagerHelper.getEventDispatcherForReactTag(reactContext, id)?.dispatchEvent(
              TitleActionEvent(UIManagerHelper.getSurfaceId(this@TitleMenuView), id, action, key)
            )
          }
          mode.finish()
          return true
        }
        override fun onDestroyActionMode(mode: ActionMode) {
          if (titleActionMode === mode) {
            titleActionMode = null
            clearOutsideDismissal()
          }
        }
        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
          outRect.set(0, 0, view.width, view.height)
        }
      }, ActionMode.TYPE_FLOATING)
      if (titleActionMode != null) installOutsideDismissal()
      titleActionMode != null
    }
  }

  /** A plain View has no TextView.Editor to finish floating ActionMode on outside
   * touches. Observe this Activity's touch dispatch only while our menu is open.
   * The toolbar has its own popup window; its action taps do not pass here.
   */
  @Suppress("DEPRECATION")
  private fun installOutsideDismissal() {
    clearOutsideDismissal()
    val window = reactContext.currentActivity?.window ?: return
    val previous = window.callback ?: return
    val callback = object : Window.Callback by previous {
      override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN ||
            event.actionMasked == MotionEvent.ACTION_OUTSIDE) {
          titleActionMode?.finish()
        }
        // Preserve the original tap/drag rather than consuming it as dismissal.
        return previous.dispatchTouchEvent(event)
      }
    }
    dismissalWindow = window
    previousWindowCallback = previous
    dismissalCallback = callback
    window.callback = callback
  }

  private fun clearOutsideDismissal() {
    val window = dismissalWindow
    val previous = previousWindowCallback
    // Never replace a callback installed after ours by another native component.
    if (window != null && previous != null && window.callback === dismissalCallback) {
      window.callback = previous
    }
    dismissalWindow = null
    previousWindowCallback = null
    dismissalCallback = null
  }

  @Suppress("DEPRECATION")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      reactContext.currentActivity?.currentFocus?.clearFocus()
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)
        ?.hideSoftInputFromWindow(windowToken, 0)
    }
    detector.onTouchEvent(event)
    return super.onTouchEvent(event)
  }

  private fun cancelTouch() {
    val event = MotionEvent.obtain(0, 0, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
    detector.onTouchEvent(event)
    event.recycle()
  }

  override fun onDetachedFromWindow() {
    cancelTouch()
    titleActionMode?.finish()
    titleActionMode = null
    clearOutsideDismissal()
    super.onDetachedFromWindow()
  }
}

private class TitleActionEvent(surfaceId: Int, viewId: Int, val action: String, val key: String) : Event<TitleActionEvent>(surfaceId, viewId) {
  override fun getEventName() = "topAction"
  override fun canCoalesce() = false
  override fun getEventData() = Arguments.createMap().apply {
    putString("action", action)
    putString("menuKey", key)
  }
}

class TitleContextMenuManager : ReactViewManager() {
  override fun getName() = "MonkeyTitleContextMenu"
  override fun createViewInstance(context: ThemedReactContext): ReactViewGroup = TitleMenuView(context)

  @ReactProp(name = "menuKey")
  fun setMenuKey(view: ReactViewGroup, key: String?) {
    (view as TitleMenuView).menuKey = key ?: ""
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    (super.getExportedCustomDirectEventTypeConstants() ?: mutableMapOf()).toMutableMap().apply {
      put("topAction", mapOf("registrationName" to "onAction"))
    }
}

private class PickSourceEvent(surface: Int, tag: Int, val source: String) : Event<PickSourceEvent>(surface, tag) {
  override fun getEventName() = "topPickSource"
  override fun canCoalesce() = false
  override fun getEventData() = Arguments.createMap().apply { putString("source", source) }
}

/**
 * 附件来源菜单。
 *
 * 不用系统 PopupMenu：它固定使用宿主 Activity 的浅色主题和旧系统图标，
 * 深色页面里会弹出一块白色直角菜单。这里自绘 PopupWindow，颜色由 JS
 * 按当前主题传入，图标换成线性的文件/图片。
 */
private class AttachmentMenuButton(val react: ThemedReactContext) : android.widget.Button(react) {
  var fileLabel = ""
  var imageLabel = ""
  var surfaceColor = "#1e1e1e"
  var textColor = "#ededed"
  var accentColor = "#ededed"
  private var popup: PopupWindow? = null

  init {
    background = null
    setOnClickListener { showMenu() }
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
  private fun color(value: String) =
      runCatching { Color.parseColor(value) }.getOrDefault(Color.BLACK)
  private fun alpha(color: Int, value: Int) = (color and 0x00FFFFFF) or (value shl 24)

  private fun showMenu() {
    val surface = color(surfaceColor)
    val fg = color(textColor)
    val accent = color(accentColor)

    val root = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(6), dp(6), dp(6), dp(6))
      background = GradientDrawable().apply {
        cornerRadius = dp(18).toFloat()
        setColor(surface)
        setStroke(dp(1), alpha(fg, 0x1A))
      }
    }

    fun addRow(label: String, icon: Int, source: String) {
      val row = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumWidth = dp(184)
        setPadding(dp(12), 0, dp(16), 0)
        background = RippleDrawable(
          ColorStateList.valueOf(alpha(accent, 0x24)),
          null,
          GradientDrawable().apply { cornerRadius = dp(12).toFloat() },
        )
      }
      val image = ImageView(context).apply {
        setImageResource(icon)
        setColorFilter(accent, PorterDuff.Mode.SRC_IN)
        layoutParams = LinearLayout.LayoutParams(dp(20), dp(20))
      }
      val text = TextView(context).apply {
        this.text = label
        setTextColor(fg)
        textSize = 15f
        includeFontPadding = false
        setPadding(dp(12), 0, 0, 0)
        maxWidth = dp(220)
        isSingleLine = true
        ellipsize = android.text.TextUtils.TruncateAt.END
      }
      row.addView(image)
      row.addView(text)
      // 触摸按下轻微缩放；hover 用前景高亮（鼠标/手写笔），触摸设备上不可见。
      row.setOnTouchListener { view, event ->
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> view.animate().scaleX(0.97f).scaleY(0.97f).setDuration(90).start()
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
            view.animate().scaleX(1f).scaleY(1f).setDuration(120).start()
        }
        false
      }
      if (Build.VERSION.SDK_INT >= 23) {
        row.setOnHoverListener { view, event ->
          when (event.actionMasked) {
            MotionEvent.ACTION_HOVER_ENTER -> view.foreground = GradientDrawable().apply {
              cornerRadius = dp(12).toFloat()
              setColor(alpha(accent, 0x12))
            }
            MotionEvent.ACTION_HOVER_EXIT -> view.foreground = null
          }
          false
        }
      }
      row.layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, dp(46),
      )
      row.setOnClickListener { choose(source) }
      root.addView(row)
    }

    addRow(fileLabel, R.drawable.ic_attachment_file, "file")
    addRow(imageLabel, R.drawable.ic_attachment_image, "image")
    root.measure(
      View.MeasureSpec.makeMeasureSpec(resources.displayMetrics.widthPixels, View.MeasureSpec.AT_MOST),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
    )
    val width = root.measuredWidth
    val height = root.measuredHeight
    val location = IntArray(2)
    getLocationOnScreen(location)
    val x = location[0].coerceIn(dp(8), maxOf(dp(8), resources.displayMetrics.widthPixels - width - dp(8)))
    val above = location[1] - height - dp(8)
    val y = if (above > dp(8)) above else location[1] + this.height + dp(8)
    val window = PopupWindow(root, width, height, true).apply {
      isOutsideTouchable = true
      // 透明背景才能让 setOutsideTouchable 生效，否则点外部不关闭。
      setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
      elevation = dp(10).toFloat()
      setOnDismissListener { popup = null }
      if (Build.VERSION.SDK_INT >= 23) {
        enterTransition = Fade().apply { duration = 120 }
        exitTransition = Fade().apply { duration = 90 }
      }
    }
    popup = window
    // 从加号上方展开：以左下角为原点放大并淡入。
    root.pivotX = 0f
    root.pivotY = height.toFloat()
    root.alpha = 0f
    root.scaleX = 0.92f
    root.scaleY = 0.92f
    window.showAtLocation(this, Gravity.TOP or Gravity.START, x, y)
    root.animate()
      .alpha(1f).scaleX(1f).scaleY(1f)
      .setDuration(160)
      .setInterpolator(DecelerateInterpolator())
      .start()
  }

  private fun choose(source: String) {
    // 留出按下缩放的时间，再收起并派发选择。
    postDelayed({
      popup?.dismiss()
      post {
        if (isAttachedToWindow) UIManagerHelper.getEventDispatcherForReactTag(react, id)?.dispatchEvent(
          PickSourceEvent(UIManagerHelper.getSurfaceId(this), id, source))
      }
    }, 90)
  }

  override fun onDetachedFromWindow() { popup?.dismiss(); super.onDetachedFromWindow() }
}

private class AttachmentMenuManager : com.facebook.react.uimanager.SimpleViewManager<AttachmentMenuButton>() {
  override fun getName() = "MonkeyAttachmentMenu"
  override fun createViewInstance(context: ThemedReactContext) = AttachmentMenuButton(context)
  @ReactProp(name = "fileLabel") fun fileLabel(view: AttachmentMenuButton, label: String?) { view.fileLabel = label.orEmpty() }
  @ReactProp(name = "imageLabel") fun imageLabel(view: AttachmentMenuButton, label: String?) { view.imageLabel = label.orEmpty() }
  @ReactProp(name = "surfaceColor") fun surfaceColor(view: AttachmentMenuButton, value: String?) { view.surfaceColor = value ?: view.surfaceColor }
  @ReactProp(name = "textColor") fun textColor(view: AttachmentMenuButton, value: String?) { view.textColor = value ?: view.textColor }
  @ReactProp(name = "accentColor") fun accentColor(view: AttachmentMenuButton, value: String?) { view.accentColor = value ?: view.accentColor }
  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf("topPickSource" to mapOf("registrationName" to "onPickSource"))
}

class TitleContextMenuPackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = emptyList()
  override fun createViewManagers(reactContext: ReactApplicationContext): List<com.facebook.react.uimanager.ViewManager<*, *>> = listOf(TitleContextMenuManager(), AttachmentMenuManager())
}
