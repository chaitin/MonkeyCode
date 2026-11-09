import React from 'react';
import { Animated, StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

import { AppNav } from '../src/components/AppNav';
import { ScreenNav } from '../src/components/ScreenHeader';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { makeTheme } from '../src/ui/theme';
import { collapsingTitleTransform } from '../src/components/CollapsingTitle';
import {
  HEADER_FADE_HEIGHT,
  headerFadeTopOffset,
} from '../src/components/HeaderBackdrop';

// 大字号下导航和渐隐终点仍跟随同一份显示偏好。
const largeTheme = makeTheme('dark', 'ink', 'large');
const FADE_OFFSET = headerFadeTopOffset(
  largeTheme.space.gap,
  largeTheme.lineHeight.h1,
);

it('折叠后的文字行框垂直居中于导航行', () => {
  const style = collapsingTitleTransform(new Animated.Value(46), {
    titlePaddingTop: 12,
    titleLineHeight: 30,
  });
  const translateY = (
    style!.transform[0] as {
      translateY: Animated.AnimatedInterpolation<number>;
    }
  ).translateY;
  const offset = (
    translateY as unknown as { __getValue(): number }
  ).__getValue();
  expect(56 + 12 + offset + (30 * 16) / 26 / 2).toBeCloseTo(28);
});

it.each([0, 46, 200])(
  '滚动 %s 时导航容器为渐隐尾部留足空间且不拦截列表点击',
  async offset => {
    const scrollY = new Animated.Value(offset);
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <ThemeProvider displayScale="large">
          <AppNav scrollY={scrollY} />
          <ScreenNav scrollY={scrollY} onBack={() => undefined} />
        </ThemeProvider>,
      );
    });
    expect(
      StyleSheet.flatten(
        tree.root.findByProps({ testID: 'app-nav' }).props.style,
      ).height,
    ).toBe(largeTheme.navHeight + FADE_OFFSET + HEADER_FADE_HEIGHT);
    expect(
      StyleSheet.flatten(
        tree.root.findByProps({ testID: 'screen-nav' }).props.style,
      ).height,
    ).toBe(largeTheme.navHeight + FADE_OFFSET + HEADER_FADE_HEIGHT);
    expect(
      tree.root.findByProps({ testID: 'app-nav' }).props.pointerEvents,
    ).toBe('box-none');
    expect(
      tree.root.findByProps({ testID: 'screen-nav' }).props.pointerEvents,
    ).toBe('box-none');
    await act(async () => tree.unmount());
  },
);
