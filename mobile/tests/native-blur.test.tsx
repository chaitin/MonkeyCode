import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { HeaderEffectsContext } from '../src/ui/header-effects';

const mockRegistered = new Set<string>();
const mockRequireNativeComponent = jest.fn((name: string) => {
  if (mockRegistered.has(name)) {
    throw new Error(`Tried to register two views with the same name ${name}`);
  }
  mockRegistered.add(name);
  return name;
});

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  // Preserve lazy RN exports: spreading them eagerly loads unavailable dev modules.
  return Object.defineProperties(Object.create(actual), {
    Platform: { value: { ...actual.Platform, OS: 'android' } },
    requireNativeComponent: {
      value: (name: string) => mockRequireNativeComponent(name),
    },
    UIManager: { value: { hasViewManagerConfig: () => true } },
    Image: { value: 'Image' },
    View: { value: 'View' },
  });
});

it('先加载页头再加载 dock，只注册一次原生模糊视图，dock 不降级', async () => {
  // 模拟 RN 的同名注册约束：原实现会在 nativeBlur() 内抛错并吞掉，返回 null。
  require('../src/components/HeaderBackdrop');
  const { nativeBlur } = require('../src/ui/native-blur');
  const Blur = nativeBlur();
  expect(Blur).not.toBeNull();
  expect(
    mockRequireNativeComponent.mock.calls.filter(
      ([name]) => name === 'MonkeyHeaderBlur',
    ),
  ).toHaveLength(1);

  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<Blur style={{ width: 300, height: 72 }} />);
  });
  const host = tree.root.findByType('MonkeyHeaderBlur' as never);
  expect(host.props.fade).toBe(false);
  await act(async () => tree.unmount());
});

it('底栏在转场或失焦时停止原生采样，保留底色与内容，结束后恢复', async () => {
  const { FrostedPanel } = require('../src/components/FrostedPanel');
  let tree!: Renderer.ReactTestRenderer;
  const panel = (allowed: boolean) => (
    <HeaderEffectsContext.Provider value={allowed}>
      <FrostedPanel
        testID="dock-probe"
        radius={32}
        tint="rgba(240,240,240,0.7)"
      >
        <React.Fragment>导航内容</React.Fragment>
      </FrostedPanel>
    </HeaderEffectsContext.Provider>
  );
  await act(async () => {
    tree = Renderer.create(panel(true));
  });
  expect(tree.root.findAllByType('MonkeyHeaderBlur' as never)).toHaveLength(1);
  await act(async () => tree.update(panel(false)));
  expect(tree.root.findAllByType('MonkeyHeaderBlur' as never)).toHaveLength(0);
  expect(
    tree.root.findByProps({ testID: 'dock-probe-tint' }).props.style[1]
      .backgroundColor,
  ).toBe('rgba(240,240,240,0.7)');
  expect(JSON.stringify(tree.toJSON())).toContain('导航内容');
  await act(async () => tree.update(panel(true)));
  expect(tree.root.findAllByType('MonkeyHeaderBlur' as never)).toHaveLength(1);
  await act(async () => tree.unmount());
});

it('输入区把唯一消息采样 ID 传给 Android 原生层，不使用外层默认目标', async () => {
  const { HeaderBackdrop } = require('../src/components/HeaderBackdrop');
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <HeaderBackdrop
        edge="bottom"
        topInset={0}
        navHeight={100}
        sourceNativeID="chat-blur-source"
      />,
    );
  });
  expect(
    tree.root.findByType('MonkeyHeaderBlur' as never).props.sourceNativeID,
  ).toBe('chat-blur-source');
  await act(async () => tree.unmount());
});
