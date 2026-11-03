/**
 * [INPUT]: 依赖 AppearanceScreen 的文案映射、store/ui 的内存快照与 AsyncStorage。
 * [OUTPUT]: 覆盖外观文案、主题色切换后的偏好快照、精简动效开关。
 * [POS]: P8 外观页的回归；只测状态与映射，不测样式细节。
 * [PROTOCOL]: 断言 store 快照（uiSnapshot），不直接读渲染出的颜色，
 *             这样主题实现调整时不会误报。本文件是 .ts，不用 JSX。
 */

// 页面用 useSafeAreaInsets 自己排版；测试里没有 SafeAreaProvider，用官方 mock
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

// 偏好写盘走 AsyncStorage；用包内自带的 jest 实现，避免碰原生模块
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Platform, StyleSheet } from 'react-native';

import {
  ACCENT_ORDER,
  AppearanceScreen,
  appearanceSummary,
  themeModeLabel,
} from '../src/screens/AppearanceScreen';
import { resetUIForTests, uiSnapshot } from '../src/store/ui';

const noop = (): void => undefined;

async function mount(
  node: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  return tree;
}

/**
 * 取带 testID 的宿主节点。
 *
 * Pressable / Switch 的 testID 会透传到内部节点，findAll 可能返回多个；
 * 这里按「有对应回调」挑出真正可操作的那个。
 */
function control(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
  prop: 'onPress' | 'onValueChange',
): ReactTestRenderer.ReactTestInstance {
  const node = tree.root.findAll(
    item =>
      item.props.testID === testID && typeof item.props[prop] === 'function',
  )[0];
  if (!node) throw new Error(`找不到可操作节点 ${testID}`);
  return node;
}

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  resetUIForTests();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('外观文案', () => {
  it('三种模式各有中文名', () => {
    expect(themeModeLabel('follow')).toBe('跟随系统');
    expect(themeModeLabel('light')).toBe('浅色');
    expect(themeModeLabel('dark')).toBe('深色');
  });

  it('设置页摘要由模式与主题色名拼成', () => {
    expect(appearanceSummary('dark', 'ink')).toBe('深色 · 墨色');
    expect(appearanceSummary('follow', 'clay')).toBe('跟随系统 · 陶土');
    expect(appearanceSummary('light', 'blue')).toBe('浅色 · 蓝');
  });

  it('主题色预设仍是九个，换调色板时这条会先红', () => {
    expect(ACCENT_ORDER).toHaveLength(9);
  });
});

describe('AppearanceScreen', () => {
  it('iOS 隐藏震动反馈开关并保留精简动效', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const tree = await mount(React.createElement(AppearanceScreen, { onBack: noop }));
    expect(tree.root.findAllByProps({ testID: 'appearance-haptics' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ accessibilityLabel: '震动反馈' })).toHaveLength(0);
    expect(control(tree, 'appearance-motion-reduced', 'onValueChange')).toBeDefined();
  });

  it('首次渲染与切换后，只有选中项绘制边框，未选中不依赖透明描边', async () => {
    const tree = await mount(React.createElement(AppearanceScreen, { onBack: noop }));
    const style = (id: string) => StyleSheet.flatten(tree.root.findByProps({ testID: id }).props.style);
    const ring = (key: string) => style(`appearance-accent-ring-${key}`);
    expect(ring('ink').borderWidth).toBe(1.5);
    for (const key of ACCENT_ORDER.filter(accent => accent !== 'ink')) {
      expect(ring(key).borderWidth).toBe(0);
    }
    const before = style('appearance-mode-frame-light');
    expect(before.borderWidth).toBe(0);
    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-accent-blue', 'onPress').props.onPress();
      control(tree, 'appearance-mode-light', 'onPress').props.onPress();
    });
    expect(ring('ink').borderWidth).toBe(0);
    expect(ring('blue').borderWidth).toBe(1.5);
    expect(ring('ink').width).toBe(ring('blue').width);
    const after = style('appearance-mode-frame-light');
    expect(after.borderWidth).toBe(1.5);
    expect(before.borderWidth + before.padding).toBe(after.borderWidth + after.padding);
    expect(style('appearance-mode-frame-follow').borderWidth).toBe(0);
    await ReactTestRenderer.act(async () => tree.unmount());
  });
  it('显示比例默认标准档，点小/大写入偏好', async () => {
    const tree = await mount(React.createElement(AppearanceScreen, { onBack: noop }));
    expect(uiSnapshot().displayScale).toBe('standard');
    // 三档只显示名称，不再展示百分比
    const labels = tree.root
      .findAll(node => typeof node.props.children === 'string')
      .map(node => node.props.children as string);
    expect(labels).toEqual(expect.arrayContaining(['小', '标准', '大']));
    expect(labels.some(text => text.endsWith('%'))).toBe(false);

    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-scale-compact', 'onPress').props.onPress();
    });
    expect(uiSnapshot().displayScale).toBe('compact');

    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-scale-large', 'onPress').props.onPress();
    });
    expect(uiSnapshot().displayScale).toBe('large');
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('点主题色写入偏好，ui 快照换成新对象', async () => {
    const tree = await mount(
      React.createElement(AppearanceScreen, { onBack: noop }),
    );
    const before = uiSnapshot();
    expect(before.accent).toBe('ink');

    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-accent-blue', 'onPress').props.onPress();
    });

    // 快照必须是新对象，否则 useUI 的订阅者不会重渲染
    expect(uiSnapshot()).not.toBe(before);
    expect(uiSnapshot().accent).toBe('blue');
  });

  it('点外观模式写入偏好', async () => {
    const tree = await mount(
      React.createElement(AppearanceScreen, { onBack: noop }),
    );
    expect(uiSnapshot().themeMode).toBe('follow');

    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-mode-dark', 'onPress').props.onPress();
    });

    expect(uiSnapshot().themeMode).toBe('dark');
  });

  it('精简动效开关写入偏好', async () => {
    const tree = await mount(
      React.createElement(AppearanceScreen, { onBack: noop }),
    );
    expect(uiSnapshot().motionReduced).toBe(false);

    await ReactTestRenderer.act(async () => {
      control(
        tree,
        'appearance-motion-reduced',
        'onValueChange',
      ).props.onValueChange(true);
    });

    expect(uiSnapshot().motionReduced).toBe(true);
  });

  it.each(['android', 'harmony'])('%s 震动反馈开关写入偏好，和精简动效同属「细节」', async platform => {
    jest.replaceProperty(Platform, 'OS', platform as typeof Platform.OS);
    const tree = await mount(
      React.createElement(AppearanceScreen, { onBack: noop }),
    );
    expect(uiSnapshot().haptics).toBe(true);

    const detail = tree.root.findAll(
      node => node.props.testID === 'appearance-section-detail',
    )[0];
    expect(detail).toBeDefined();
    // 开关挂在「细节」分组里，不是另起一页
    expect(
      detail.findAll(node => node.props.testID === 'appearance-haptics').length,
    ).toBeGreaterThan(0);

    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-haptics', 'onValueChange').props.onValueChange(
        false,
      );
    });

    expect(uiSnapshot().haptics).toBe(false);
  });

  it('返回按钮交回上一页', async () => {
    const onBack = jest.fn();
    const tree = await mount(React.createElement(AppearanceScreen, { onBack }));

    await ReactTestRenderer.act(async () => {
      control(tree, 'appearance-back', 'onPress').props.onPress();
    });

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
