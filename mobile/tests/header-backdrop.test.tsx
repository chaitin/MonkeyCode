import React from 'react';
import { Animated, Image, StyleSheet, UIManager, View } from 'react-native';
import Renderer, { act } from 'react-test-renderer';

jest.mock('@react-native-community/blur', () => ({
  BlurView: (props: object) => require('react').createElement('MockBlur', props),
}));
jest.mock('@react-native-masked-view/masked-view', () => ({
  __esModule: true,
  default: (props: object) => require('react').createElement('MockMask', props),
}));

import { HeaderBackdrop, headerFadeTopOffset, headerMaskAlpha, HEADER_FADE_HEIGHT } from '../src/components/HeaderBackdrop';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { HeaderEffectsContext } from '../src/ui/header-effects';

describe('渐隐页头背景', () => {
  it('滚动后模糊覆盖区接收触摸，回到顶部后恢复穿透', async () => {
    const scrollY = new Animated.Value(0);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => { tree = Renderer.create(<HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />); });
    const frame = () => tree.root.findByProps({ testID: 'header-backdrop' });
    expect(frame().props.pointerEvents).toBe('none');
    expect(frame().props.onStartShouldSetResponder()).toBe(false);
    await act(async () => scrollY.setValue(100));
    expect(frame().props.pointerEvents).toBe('auto');
    expect(frame().props.onStartShouldSetResponder()).toBe(true);
    await act(async () => scrollY.setValue(0));
    expect(frame().props.pointerEvents).toBe('none');
    await act(async () => tree.unmount());
  });
  beforeEach(() => { jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(true); });
  afterEach(() => jest.restoreAllMocks());
  it('墨色不画状态栏阴影，有色强调色才画', async () => {
    let tree!: Renderer.ReactTestRenderer;
    const view = (accent: 'ink' | 'clay') => (
      <ThemeProvider mode="light" accent={accent}>
        <HeaderBackdrop scrollY={new Animated.Value(0)} topInset={24} navHeight={56} />
      </ThemeProvider>
    );
    await act(async () => { tree = Renderer.create(view('ink')); });
    expect(tree.root.findAllByProps({ testID: 'header-accent-shadow' })).toHaveLength(0);
    await act(async () => tree.update(view('clay')));
    expect(tree.root.findAllByProps({ testID: 'header-accent-shadow' }).length).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it('页头使用当前页面背景色打底，尾部沿相同颜色渐隐', async () => {
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => { tree = Renderer.create(
      <ThemeProvider mode="light" accent="ink">
        <HeaderBackdrop scrollY={new Animated.Value(0)} topInset={24} navHeight={56} />
      </ThemeProvider>
    ); });
    const tint = tree.root.findByProps({ testID: 'header-background-tint' });
    const children = tint.props.children;
    expect(children[0].props.style.backgroundColor).toBeTruthy();
    expect(StyleSheet.flatten(children[1].props.style).tintColor).toBe(children[0].props.style.backgroundColor);
    await act(async () => tree.unmount());
  });

  it('转场期间不挂原生模糊采样，避免新旧页面被一起带入', async () => {
    let tree!: Renderer.ReactTestRenderer;
    const scrollY = new Animated.Value(0);
    await act(async () => { tree = Renderer.create(
      <HeaderEffectsContext.Provider value={false}>
        <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />
      </HeaderEffectsContext.Provider>
    ); });
    await act(async () => scrollY.setValue(100));
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
    await act(async () => tree.unmount());
  });
  it('蒙版从完整遮挡平滑降到透明，不反向变浓', () => {
    const alpha = Array.from({ length: 64 }, (_, i) => headerMaskAlpha(i));
    expect(alpha[0]).toBe(1);
    expect(alpha[63]).toBe(0);
    alpha.slice(1).forEach((a, i) => expect(a).toBeLessThanOrEqual(alpha[i]));
    expect(HEADER_FADE_HEIGHT).toBe(64);
  });

  it('未提供滚动量时不画背景，不改变静态页头', async () => {
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => { tree = Renderer.create(<HeaderBackdrop topInset={24} navHeight={56} />); });
    expect(tree.toJSON()).toBeNull();
    await act(async () => tree.unmount());
  });

  it('只采样一次背景，连续蒙版无白色叠层，窗口不越出屏幕且尾部留64dp', async () => {
    jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(true);
    const scrollY = new Animated.Value(0);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => { tree = Renderer.create(<HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />); });
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
    await act(async () => scrollY.setValue(1));
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(1);
    const mask = tree.root.findByType('MockMask' as never);
    expect(mask.props.maskElement.type).toBe(View);
    expect(mask.props.maskElement.props.children[1].type).toBe(Image);
    expect(tree.root.findByType('MockBlur' as never).props.blurAmount).toBe(12);
    const frame = tree.root.findByProps({ testID: 'header-backdrop' });
    const style = StyleSheet.flatten(frame.props.style);
    expect(style.opacity.__getValue()).toBeGreaterThan(0);
    await act(async () => scrollY.setValue(46));
    expect(style.opacity.__getValue()).toBe(1);
    expect(style.top).toBe(0);
    expect(style.height).toBe(24 + 56 + 64);
    expect(style.borderBottomWidth).toBeUndefined();
    await act(async () => tree.unmount());
    jest.restoreAllMocks();
  });

  it('渐隐带高度可收短，容器与蒙版同步变浅，边界随之上移', async () => {
    const scrollY = new Animated.Value(1);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56}
          fadeTopOffset={-16} fadeHeight={24} />,
      );
    });
    const style = StyleSheet.flatten(
      tree.root.findByProps({ testID: 'header-backdrop' }).props.style,
    );
    // 24 + 56 - 16 + 24 = 88：只比导航行底多 8dp
    expect(style.height).toBe(24 + 56 + 8);
    const fade = tree.root.findAllByType(Image).find(node =>
      StyleSheet.flatten(node.props.style)?.width === '100%');
    expect(StyleSheet.flatten(fade!.props.style).height).toBe(24);
    await act(async () => tree.unmount());
  });

  it('渐隐在标题文字 3/4 处结束，之下内容完整可见', async () => {
    // 12 + 30 × 0.75 − 64 = −29.5：渐隐带整体上移，终点落在标题文字 3/4。
    expect(headerFadeTopOffset(12, 30)).toBeCloseTo(-29.5);

    const scrollY = new Animated.Value(1);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} fadeTopOffset={-29.5} />,
      );
    });
    const style = StyleSheet.flatten(
      tree.root.findByProps({ testID: 'header-backdrop' }).props.style,
    );
    // 容器底 = 24 + 56 + 12 + 22.5 = 标题文字 3/4，正好是渐隐归零的位置。
    expect(style.height).toBeCloseTo(24 + 56 + 12 + 30 * 0.75);
    await act(async () => tree.unmount());
  });

  it('不传下移量时保持旧行为：紧贴导航行底开始渐隐', async () => {
    const scrollY = new Animated.Value(1);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(<HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />);
    });
    const style = StyleSheet.flatten(
      tree.root.findByProps({ testID: 'header-backdrop' }).props.style,
    );
    expect(style.height).toBe(24 + 56 + 64);
    await act(async () => tree.unmount());
  });
});
