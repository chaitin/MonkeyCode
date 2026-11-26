package com.chaitin.monkeyai

import android.content.Context
import android.graphics.Rect
import android.view.ActionMode
import android.view.GestureDetector
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.Window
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

private class AttachmentMenuButton(val react: ThemedReactContext) : android.widget.Button(react) {
  var fileLabel = ""
  var imageLabel = ""
  private var popup: android.widget.PopupMenu? = null
  init {
    background = null
    setOnClickListener {
      val menu = android.widget.PopupMenu(context, this)
      popup = menu
      menu.menu.add(0, 1, 0, fileLabel).setIcon(android.R.drawable.ic_menu_save)
      menu.menu.add(0, 2, 1, imageLabel).setIcon(android.R.drawable.ic_menu_gallery)
      if (android.os.Build.VERSION.SDK_INT >= 29) menu.setForceShowIcon(true)
      var selected: String? = null
      menu.setOnMenuItemClickListener { selected = if (it.itemId == 1) "file" else "image"; true }
      menu.setOnDismissListener {
        popup = null
        selected?.let { source -> post {
          if (isAttachedToWindow) UIManagerHelper.getEventDispatcherForReactTag(react, id)?.dispatchEvent(
            PickSourceEvent(UIManagerHelper.getSurfaceId(this), id, source))
        } }
      }
      menu.show()
    }
  }
  override fun onDetachedFromWindow() { popup?.dismiss(); super.onDetachedFromWindow() }
}

private class AttachmentMenuManager : com.facebook.react.uimanager.SimpleViewManager<AttachmentMenuButton>() {
  override fun getName() = "MonkeyAttachmentMenu"
  override fun createViewInstance(context: ThemedReactContext) = AttachmentMenuButton(context)
  @ReactProp(name = "fileLabel") fun fileLabel(view: AttachmentMenuButton, label: String?) { view.fileLabel = label.orEmpty() }
  @ReactProp(name = "imageLabel") fun imageLabel(view: AttachmentMenuButton, label: String?) { view.imageLabel = label.orEmpty() }
  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf("topPickSource" to mapOf("registrationName" to "onPickSource"))
}

class TitleContextMenuPackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = emptyList()
  override fun createViewManagers(reactContext: ReactApplicationContext): List<com.facebook.react.uimanager.ViewManager<*, *>> = listOf(TitleContextMenuManager(), AttachmentMenuManager())
}
