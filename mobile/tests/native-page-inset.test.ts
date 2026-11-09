import {
  appKeyboardInset,
  nativePageBottomInset,
} from '../src/ui/native-page-inset';

it('鸿蒙收起键盘后根页面不留导航栏底边距，内容可铺到底', () => {
  expect(nativePageBottomInset('harmony', 0)).toBe(0);
});

it('鸿蒙独立页面仍让出完整键盘高度，不再叠加底部安全区', () => {
  expect(nativePageBottomInset('harmony', 320)).toBe(320);
  expect(nativePageBottomInset('harmony', -1)).toBe(0);
});

it('Android 独立页面由原生容器让键盘，React 页面不重复留空', () => {
  expect(nativePageBottomInset('android', 320)).toBe(0);
});

it('native Android pages reserve IME space once while legacy and sidebar inputs keep root avoidance', () => {
  expect(appKeyboardInset('android', 320, true)).toBe(0);
  expect(appKeyboardInset('android', 320, true, true)).toBe(320);
  expect(appKeyboardInset('android', 320, false)).toBe(320);
  expect(appKeyboardInset('ios', 320, false)).toBe(320);
  expect(appKeyboardInset('harmony', 320, false)).toBe(320);
  expect(appKeyboardInset('android', -1, false)).toBe(0);
});
