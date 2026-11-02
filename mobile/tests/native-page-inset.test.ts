import { nativePageBottomInset } from '../src/ui/native-page-inset';

it('鸿蒙收起键盘后根页面不留导航栏底边距，内容可铺到底', () => {
  expect(nativePageBottomInset('harmony', 0)).toBe(0);
});

it('鸿蒙独立页面仍让出完整键盘高度，不再叠加底部安全区', () => {
  expect(nativePageBottomInset('harmony', 320)).toBe(320);
  expect(nativePageBottomInset('harmony', -1)).toBe(0);
});

it('Android 继续由外层容器让键盘，不改变现有布局', () => {
  expect(nativePageBottomInset('android', 320)).toBe(0);
});
