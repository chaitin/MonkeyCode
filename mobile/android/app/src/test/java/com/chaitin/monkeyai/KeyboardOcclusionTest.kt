package com.chaitin.monkeyai

import org.junit.Assert.assertEquals
import org.junit.Test

class KeyboardOcclusionTest {
  @Test fun fullWindowReservesOnlyTheOverlappingKeyboardArea() {
    assertEquals(720, remainingImeInset(720, 1920, 1920, 1920))
  }
  @Test fun alreadyResizedWindowDoesNotReserveTheKeyboardTwice() {
    assertEquals(0, remainingImeInset(720, 1200, 1920, 1200))
  }
  @Test fun partialWindowOverlapUsesScreenCoordinates() {
    assertEquals(400, remainingImeInset(600, 2200, 2400, 1600))
  }
  @Test fun keyboardHiddenNeverAddsPaddingToATransformedPage() {
    assertEquals(0, remainingImeInset(0, 2016, 1920, 1920))
  }
  @Test fun invalidOrOccludedContainersStayWithinTheirOwnBounds() {
    assertEquals(0, remainingImeInset(720, 1920, 1920, 0))
    assertEquals(300, remainingImeInset(720, 1920, 1920, 300))
    assertEquals(0, remainingImeInset(-1, 1920, 1920, 1920))
  }
}
