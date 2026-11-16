import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Animated, StyleSheet, Text } from 'react-native';
import { ScreenNav, ScreenTitle } from '../src/components/ScreenHeader';
import {
  HeaderBackdrop,
  HEADER_FADE_HEIGHT,
} from '../src/components/HeaderBackdrop';
import { makeTheme } from '../src/ui/theme';
import { ProjectScreen } from '../src/screens/ProjectScreen';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';

// 文案来自 i18n；这组断言写的是简中原文。
// 必须在这里同步执行：describe.each 的参数在收集阶段就已求值，
// 放进 beforeAll 会晚一步，拿到的还是键名。
installLocales();
setLocale('zh-CN');
import { DirectoryScreen } from '../src/screens/DirectoryScreen';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/store/devices', () => ({
  useDevices: () => ({ devices: [] }),
}));

it.each([
  [ProjectScreen, '选择项目', 'project-back', { title: '选择项目' }],
  [DirectoryScreen, '选择工作目录', 'directory-back', { title: '选择工作目录' }],
] as const)(
  '%s 标题常驻返回键右侧，第二行保留主机状态',
  async (Screen, title, backTestID, props) => {
    const onBack = jest.fn();
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <Screen
          machineId=""
          onBack={onBack}
          onPick={jest.fn()}
          {...props}
        />,
      );
    });
    expect(tree.root.findAllByType(ScreenTitle)).toHaveLength(0);
    const nav = tree.root.findByType(ScreenNav);
    expect(nav.props.title).toBe(title);
    expect(nav.props.backTestID).toBe(backTestID);
    expect(nav.props.subtitle).toBeTruthy();
    expect(
      StyleSheet.flatten(
        tree.root.findByProps({ testID: 'screen-nav' }).props.style,
      ).height,
    ).toBe(makeTheme('dark').navHeight); // 默认显示比例 85%
    expect(
      tree.root.findAllByProps({ testID: 'screen-nav-subtitle' }).length,
    ).toBeGreaterThan(0);
    nav.props.onBack();
    expect(onBack).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  },
);

it('固定标题下方留出遮挡间距，使上推的正文提前渐隐', async () => {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <ScreenNav
        title="选择项目"
        subtitle={<Text>状态</Text>}
        scrollY={new Animated.Value(1)}
        onBack={jest.fn()}
      />,
    );
  });
  const nav = tree.root.findByType(HeaderBackdrop);
  expect(nav.props.fadeHeight).toBeLessThan(HEADER_FADE_HEIGHT);
  expect(nav.props.fadeTopOffset).toBeGreaterThan(0);
  const extension = nav.props.fadeTopOffset + nav.props.fadeHeight;
  expect(extension).toBeGreaterThan(
    makeTheme('dark').typography.body.lineHeight,
  );
  expect(
    StyleSheet.flatten(
      tree.root.findByProps({ testID: 'screen-nav' }).props.style,
    ).height,
  ).toBe(makeTheme('dark').navHeight + extension);
  await act(async () => tree.unmount());
});

it('固定标题支持单行模式，不预留第二行或大标题区域', async () => {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<ScreenNav title="选择项目" onBack={jest.fn()} />);
  });
  expect(
    tree.root.findAllByProps({ testID: 'screen-nav-subtitle' }),
  ).toHaveLength(0);
  expect(
    StyleSheet.flatten(
      tree.root.findByProps({ testID: 'screen-nav' }).props.style,
    ).height,
  ).toBe(makeTheme('dark').navHeight); // 默认显示比例 85%
  await act(async () => tree.unmount());
});

it('目录选择器仍支持自定义标题与返回文案', async () => {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <DirectoryScreen
        machineId=""
        onBack={jest.fn()}
        onPick={jest.fn()}
        title="选择项目目录"
        backLabel="返回项目管理"
      />,
    );
  });
  expect(tree.root.findByType(ScreenNav).props.title).toBe('选择项目目录');
  expect(tree.root.findByType(ScreenNav).props.backLabel).toBe('返回项目管理');
  await act(async () => tree.unmount());
});
