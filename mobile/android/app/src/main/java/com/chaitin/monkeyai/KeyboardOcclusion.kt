package com.chaitin.monkeyai

/** Only the keyboard area still overlapping this container needs to be reserved. */
internal fun remainingImeInset(imeBottom: Int, containerBottom: Int, windowBottom: Int, height: Int): Int {
  if (imeBottom <= 0 || height <= 0) return 0
  val keyboardTop = windowBottom - imeBottom
  return (containerBottom - keyboardTop).coerceIn(0, height)
}
