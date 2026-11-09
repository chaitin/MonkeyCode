package com.chaitin.monkeyai

import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import kotlin.math.abs

/** 仅取消横拖路径上正文的待执行长按，不消费事件、不禁用原地选字或输入框编辑。 */
internal class HorizontalDragLongPressGuard(private val slop: Float) {
  private var originX = 0f
  private var originY = 0f
  private val targets = mutableListOf<TextView>()

  fun observe(root: View, event: MotionEvent) {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        targets.clear()
        originX = event.rawX
        originY = event.rawY
        collect(root, originX.toInt(), originY.toInt())
      }
      MotionEvent.ACTION_MOVE -> {
        if (isHorizontalDrag(event.rawX - originX, event.rawY - originY, slop)) {
          targets.forEach { it.cancelLongPress() }
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN ->
        targets.clear()
    }
  }

  private fun collect(view: View, x: Int, y: Int) {
    if (view.visibility != View.VISIBLE) return
    val bounds = Rect()
    if (!view.getGlobalVisibleRect(bounds) || !bounds.contains(x, y)) return
    if (view is TextView && view !is EditText && view.isTextSelectable) targets.add(view)
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) collect(view.getChildAt(index), x, y)
    }
  }

  companion object {
    fun isHorizontalDrag(dx: Float, dy: Float, slop: Float): Boolean =
      abs(dx) > slop && abs(dx) > abs(dy)
  }
}
