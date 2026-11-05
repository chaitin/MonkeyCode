/** Native page surfaces own keyboard geometry; system navigation space stays with page controls. */
export function nativePageBottomInset(os: string, keyboard: number): number {
  return os === 'harmony' && keyboard > 0 ? keyboard : 0;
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
