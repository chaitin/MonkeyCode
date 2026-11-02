/** 鸿蒙独立 Surface 只让键盘；底部导航安全区交给页面内的贴底控件。 */
export function nativePageBottomInset(os: string, keyboard: number): number {
  return os === 'harmony' && keyboard > 0 ? keyboard : 0;
}
