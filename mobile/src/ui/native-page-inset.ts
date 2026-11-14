/** Native page surfaces own keyboard geometry; system navigation space stays with page controls. */
export function nativePageBottomInset(
  os: string,
  keyboard: number,
  sdkInt = 0,
): number {
  if (keyboard <= 0) return 0;
  if (os === 'harmony') return keyboard;
  // Android 10 及更早的 WindowInsets 不提供可靠的 IME 动画/几何，交给 JS 让位。
  if (os === 'android' && sdkInt < 30) return keyboard;
  return 0;
}

/** Android's native page container follows IME insets; legacy pages still use the App root. */
export function appKeyboardInset(
  os: string,
  keyboard: number,
  nativeAndroid: boolean,
  rootInputActive = false,
): number {
  if (os === 'android' && nativeAndroid && !rootInputActive) return 0;
  return Math.max(0, keyboard);
}
