/**
 * [INPUT]: 依赖 ConversationBackground 的几何 hook 与背景图层、store/ui 的本地偏好。
 * [OUTPUT]: 覆盖「背景几何与键盘无关」：高度被压矮时不重算、宽变时重算、source 引用稳定、图层按冻结尺寸绘制。
 * [POS]: 对话背景的回归；键盘开合不再触发整页重渲染与整图重裁。
 * [PROTOCOL]: 几何规则见 mobile/docs/UI-COMPOSITION.md「外观与对话背景」。
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Image, StyleSheet, type LayoutChangeEvent } from 'react-native';

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ConversationBackground,
  useConversationBackground,
  type ConversationBackgroundSource,
} from '../src/components/ConversationBackground';
import {
  resetUIForTests,
  setChatBackground,
  setChatBackgroundOpacity,
} from '../src/store/ui';

let sources: (ConversationBackgroundSource | undefined)[] = [];
let layout: ((event: LayoutChangeEvent) => void) | undefined;

function Probe(): React.ReactElement {
  const { background, onLayout } = useConversationBackground();
  sources.push(background);
  layout = onLayout;
  return <ConversationBackground source={background} />;
}

/** 布局事件的最小形状：hook 只读 nativeEvent.layout 的宽高 */
const frame = (width: number, height: number) =>
  ({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }) as LayoutChangeEvent;

beforeEach(async () => {
  await AsyncStorage.clear();
  resetUIForTests();
  sources = [];
  layout = undefined;
  setChatBackground('file:///app/background.jpg');
  setChatBackgroundOpacity(0.37);
});

async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<Probe />);
  });
  return tree;
}

it('键盘弹出压矮可视区时不改变背景几何，也不产生新的 source', async () => {
  const tree = await mount();
  await act(async () => layout?.(frame(393, 850)));
  const settled = sources.at(-1)!;
  expect(settled).toMatchObject({ width: 393, height: 850 });
  const image = () =>
    tree.root
      .findAllByType(Image)
      .find(node => node.props.testID === 'conversation-background')!;
  const renderedBefore = image();

  // 键盘弹起：宽不变、高被压到 500
  await act(async () => layout?.(frame(393, 500)));
  expect(sources.at(-1)).toBe(settled);
  // source 引用不变，memo 化的背景图层不重挂、图片也不重裁
  expect(image()).toBe(renderedBefore);

  // 收起键盘长回原高度：仍不重算
  await act(async () => layout?.(frame(393, 850)));
  expect(sources.at(-1)).toBe(settled);

  await act(async () => tree.unmount());
});

it('比上次更高或宽度变化（旋转）时重新取几何', async () => {
  const tree = await mount();
  await act(async () => layout?.(frame(393, 600)));
  expect(sources.at(-1)).toMatchObject({ width: 393, height: 600 });
  await act(async () => layout?.(frame(393, 850)));
  expect(sources.at(-1)).toMatchObject({ width: 393, height: 850 });
  // 横屏：宽变了就按当前尺寸重算，不受「只增不减」影响
  await act(async () => layout?.(frame(850, 393)));
  expect(sources.at(-1)).toMatchObject({ width: 850, height: 393 });
  await act(async () => tree.unmount());
});

it('背景图层按冻结尺寸绘制，父层只负责裁切', async () => {
  const tree = await mount();
  await act(async () => layout?.(frame(393, 850)));
  const image = tree.root
    .findAllByType(Image)
    .find(node => node.props.testID === 'conversation-background')!;
  const style = StyleSheet.flatten(image.props.style) as Record<
    string,
    unknown
  >;
  expect(style.width).toBe(393);
  expect(style.height).toBe(850);
  expect(style.opacity).toBe(0.37);

  // 不能用 absoluteFill：那会跟着父层高度重新缩放整张图
  expect(style.position).not.toBe('absolute');
  expect(style.bottom).toBeUndefined();
  await act(async () => tree.unmount());
});
