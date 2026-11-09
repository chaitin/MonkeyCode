/**
 * [INPUT]: 依赖 keyboard 的底部安全区来源与 IME 责任方上下文。
 * [OUTPUT]: 验证原生页面容器负责 IME 时不再按键盘事件切换底部安全区。
 * [POS]: 输入法开合回跳的回归；切换点错位会让输入卡在动画结束后多跳一格。
 */

import React from 'react';
import { Keyboard } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Renderer, { act } from 'react-test-renderer';
import { ImeOwnerProvider, useBottomBarInset } from '../src/ui/keyboard';

type Handler = (event: { endCoordinates: { height: number; screenY: number } }) => void;
let handlers: Handler[] = [];

beforeEach(() => {
  handlers = [];
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, handler: Handler) => {
    if (name === 'keyboardDidShow' || name === 'keyboardWillShow') handlers.push(handler);
    return { remove: jest.fn() } as never;
  }) as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function render(owner: 'root' | 'native') {
  let inset = 0;
  function Probe() {
    inset = useBottomBarInset();
    return null;
  }
  let tree!: Renderer.ReactTestRenderer;
  act(() => {
    tree = Renderer.create(
      <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 48, left: 0, right: 0 }}>
        <ImeOwnerProvider value={owner}>
          <Probe />
        </ImeOwnerProvider>
      </SafeAreaInsetsContext.Provider>,
    );
  });
  return { tree, inset: () => inset };
}

it('根容器负责键盘让位时，键盘弹起后归零、收起后补回导航区', () => {
  const probe = render('root');
  expect(probe.inset()).toBe(48);
  act(() => handlers.forEach(handler => handler({ endCoordinates: { height: 720, screenY: 1400 } })));
  expect(probe.inset()).toBe(0);
  act(() => probe.tree.unmount());
});

it('原生页面容器负责键盘让位时，导航区恒定保留，不随键盘事件切换', () => {
  const probe = render('native');
  expect(probe.inset()).toBe(48);
  act(() => handlers.forEach(handler => handler({ endCoordinates: { height: 720, screenY: 1400 } })));
  expect(probe.inset()).toBe(48);
  act(() => probe.tree.unmount());
});
