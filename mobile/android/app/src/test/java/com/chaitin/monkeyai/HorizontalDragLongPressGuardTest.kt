package com.chaitin.monkeyai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HorizontalDragLongPressGuardTest {
  @Test fun stationaryTouchKeepsSelection() {
    assertFalse(HorizontalDragLongPressGuard.isHorizontalDrag(0f, 0f, 8f))
    assertFalse(HorizontalDragLongPressGuard.isHorizontalDrag(7f, 2f, 8f))
  }

  @Test fun verticalScrollDoesNotBecomeHorizontalDrag() {
    assertFalse(HorizontalDragLongPressGuard.isHorizontalDrag(10f, 30f, 8f))
  }

  @Test fun horizontalDragCancelsPendingSelectionInBothDirections() {
    assertTrue(HorizontalDragLongPressGuard.isHorizontalDrag(20f, 2f, 8f))
    assertTrue(HorizontalDragLongPressGuard.isHorizontalDrag(-20f, 2f, 8f))
  }
}
