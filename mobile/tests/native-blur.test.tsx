import React from 'react';
import Renderer, { act } from 'react-test-renderer';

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

it('加载页头后复用同一原生模糊视图，不重复注册', async () => {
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
