/**
 * [INPUT]: 依赖 ConversationBackground 的几何函数与背景图层、store/ui 的本地偏好。
 * [OUTPUT]: 覆盖「背景几何与键盘/页面布局无关」：只取物理屏幕、开合键盘不重算、
 *           旋转才更新、对话页与新对话页得到同一份几何、图层按该尺寸绘制。
 * [POS]: 对话背景的回归；键盘开合不再让背景缩放，两页之间也不再有大小差。
 * [PROTOCOL]: 几何规则见 mobile/docs/UI-COMPOSITION.md「外观与对话背景」。
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Dimensions, Image, StyleSheet } from 'react-native';

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ConversationBackground,
  backgroundGeometry,
  useConversationBackground,
  type ConversationBackgroundSource,
} from '../src/components/ConversationBackground';
import {
  resetUIForTests,
  setChatBackground,
  setChatBackgroundOpacity,
} from '../src/store/ui';

let sources: (ConversationBackgroundSource | undefined)[] = [];

function Probe(): React.ReactElement {
  const { background } = useConversationBackground();
  sources.push(background);
  return <ConversationBackground source={background} />;
}

/** 屏幕 393×850；窗口先给一个被输入法压矮的值，确保几何不取它 */
const SCREEN = { width: 393, height: 850 };
const WINDOW_WITH_IME = { width: 393, height: 500 };

let emitChange: ((size: { screen: { width: number; height: number }; window: { width: number; height: number } }) => void) | undefined;

beforeEach(async () => {
  await AsyncStorage.clear();
  resetUIForTests();
  sources = [];
  emitChange = undefined;
  setChatBackground('file:///app/background.jpg');
  setChatBackgroundOpacity(0.37);
  jest.spyOn(Dimensions, 'get').mockImplementation(name =>
    name === 'screen' ? { ...SCREEN, scale: 1, fontScale: 1 } : { ...WINDOW_WITH_IME, scale: 1, fontScale: 1 },
  );
  jest.spyOn(Dimensions, 'addEventListener').mockImplementation((_event, handler) => {
    emitChange = handler as never;
    return { remove: () => {} } as never;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<Probe />);
  });
  return tree;
}

it('几何只取物理屏幕：输入法的窗口高度不参与', async () => {
  const tree = await mount();
  // 窗口被输入法压到 500，几何仍是整屏 850
  expect(sources.at(-1)).toMatchObject({ width: 393, height: 850 });
  await act(async () => tree.unmount());
});

it('屏幕尺寸没就绪时退回窗口尺寸', () => {
  expect(backgroundGeometry({ width: 0, height: 0 }, SCREEN)).toEqual(SCREEN);
  expect(backgroundGeometry(undefined, SCREEN)).toEqual(SCREEN);
  expect(backgroundGeometry(SCREEN, WINDOW_WITH_IME)).toEqual(SCREEN);
  expect(backgroundGeometry(undefined, undefined)).toEqual({
    width: 0,
    height: 0,
  });
});

it('旋转后按新的屏幕尺寸重算，同一尺寸则复用原 source', async () => {
  const tree = await mount();
  const portrait = sources.at(-1)!;
  // 同一个尺寸再报一次：不产生新对象，memo 化的图层不重画
  await act(async () => emitChange?.({ screen: SCREEN, window: SCREEN }));
  expect(sources.at(-1)).toBe(portrait);
  // 横屏：屏幕宽高互换
  const landscape = { width: 850, height: 393 };
  await act(async () => emitChange?.({ screen: landscape, window: landscape }));
  expect(sources.at(-1)).toMatchObject(landscape);
  expect(sources.at(-1)).not.toBe(portrait);
  await act(async () => tree.unmount());
});

it('对话页与新对话页拿到同一份几何，切换页面不跳', async () => {
  // 两个页面各自挂载一次 hook（父容器不同），几何必须完全一致
  const first = await mount();
  const fromChat = sources.at(-1)!;
  await act(async () => first.unmount());
  const second = await mount();
  const fromNewTask = sources.at(-1)!;
  expect(fromNewTask).toMatchObject({
    width: fromChat.width,
    height: fromChat.height,
  });
  await act(async () => second.unmount());
});

it('背景图层按屏幕尺寸绘制，父层只负责裁切', async () => {
  const tree = await mount();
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
