package com.chaitin.monkeyai

/** Only the keyboard area still overlapping this container needs to be reserved. */
internal fun remainingImeInset(imeBottom: Int, containerBottom: Int, windowBottom: Int, height: Int): Int {
  if (imeBottom <= 0 || height <= 0) return 0
  val keyboardTop = windowBottom - imeBottom
  return (containerBottom - keyboardTop).coerceIn(0, height)
}

/**
 * 原生容器实际要让出的键盘高度。
 *
 * 页面自己的贴底元素（输入卡、页脚）恒定让出系统导航区，而键盘盖住的正是
 * 那一条。容器只补「键盘高度减去导航区」，两边相加正好停在键盘顶边：
 * 开合全程不需要 JS 在动画结束后再切换一次底部安全区。
 */
internal fun imePagePadding(remaining: Int, navigationBottom: Int): Int {
  if (remaining <= 0) return 0
  return (remaining - navigationBottom.coerceAtLeast(0)).coerceAtLeast(0)
}
