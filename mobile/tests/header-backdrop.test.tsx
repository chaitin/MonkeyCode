import React from 'react';
import { Animated, StyleSheet, UIManager } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import Svg, { Image as SvgImage, Rect, Stop } from 'react-native-svg';

jest.mock('@react-native-community/blur', () => ({
  BlurView: (props: object) =>
    require('react').createElement('MockBlur', props),
}));
jest.mock('@react-native-masked-view/masked-view', () => ({
  __esModule: true,
  default: (props: object) => require('react').createElement('MockMask', props),
}));

import {
  HeaderBackdrop,
  headerFadeTopOffset,
  headerMaskAlpha,
  HEADER_FADE_HEIGHT,
} from '../src/components/HeaderBackdrop';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { HeaderEffectsContext } from '../src/ui/header-effects';
import { ComposerBackdropFrame } from '../src/ui/app-design';

describe('渐隐页头背景', () => {
  it('输入区模糊按中间高度重新布局，底部始终固定且不叠加父层布局动画', async () => {
    let tree!: Renderer.ReactTestRenderer;
    let advance: ((height: number) => void) | undefined;
    const timing = jest.spyOn(Animated, 'timing').mockImplementation(value => ({
      start: () => {
        advance = height => (value as Animated.Value).setValue(height);
      },
      stop: jest.fn(),
      reset: jest.fn(),
    }));
    const view = (height: number) => (
      <HeaderBackdrop
        edge="bottom"
        BottomFrame={ComposerBackdropFrame}
        topInset={0}
        navHeight={height}
        fadeHeight={64}
        fadeTopOffset={-64}
      />
    );
    try {
      await act(async () => {
        tree = Renderer.create(view(260));
      });
      await act(async () => tree.update(view(100)));
      const frame = tree.root
        .findByType(ComposerBackdropFrame)
        .findByType(Animated.View);
      expect(frame.props.layout).toBeUndefined();
      const style = StyleSheet.flatten(frame.props.style);
      expect(style.bottom).toBe(0);
      expect(style.transform).toBeUndefined();
      expect(style.height.__getValue()).toBe(260);
      for (const height of [220, 160, 100]) {
        await act(async () => advance?.(height));
        expect(style.height.__getValue()).toBe(height);
      }
    } finally {
      await act(async () => tree?.unmount());
      timing.mockRestore();
    }
  });

  it('底部输入区无需滚动即可模糊，渐隐从顶部进入且不拦截消息滚动', async () => {
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <ThemeProvider mode="light" accent="clay">
          <HeaderBackdrop
            edge="bottom"
            topInset={0}
            navHeight={100}
            fadeHeight={64}
            sourceNativeID="chat-blur-source"
          />
        </ThemeProvider>,
      );
    });
    try {
      expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(1);
      const frame = tree.root.findByProps({ testID: 'composer-backdrop' });
      expect(frame.props.pointerEvents).toBe('none');
      expect(frame.props.onStartShouldSetResponder()).toBe(false);
      const style = StyleSheet.flatten(frame.props.style);
      expect(style.bottom).toBe(0);
      expect(style.top).toBeUndefined();
      expect(style.height).toBe(100 + 64);
      const mask = tree.root.findByType('MockMask' as never).props.maskElement;
      expect(mask.props.children[0].props.height).toBe(64);
      expect(mask.props.children[0].props.reverse).toBe(true);
      expect(
        tree.root.findAllByProps({ testID: 'header-accent-shadow' }),
      ).toHaveLength(0);
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  it('底部浮层遵循转场期间暂停原生采样的约束', async () => {
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <HeaderEffectsContext.Provider value={false}>
          <HeaderBackdrop edge="bottom" topInset={0} navHeight={100} />
        </HeaderEffectsContext.Provider>,
      );
    });
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
    await act(async () => tree.unmount());
  });
  it('滚动后模糊覆盖区接收触摸，回到顶部后恢复穿透', async () => {
    const scrollY = new Animated.Value(0);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />,
      );
    });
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
  beforeEach(() => {
    jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(true);
  });
  afterEach(() => jest.restoreAllMocks());
  it('默认和自定义主题都常驻顶部渐变', async () => {
    let tree!: Renderer.ReactTestRenderer;
    const view = (accent: 'ink' | 'clay') => (
      <ThemeProvider mode="light" accent={accent}>
        <HeaderBackdrop
          scrollY={new Animated.Value(0)}
          topInset={24}
          navHeight={56}
        />
      </ThemeProvider>
    );
    await act(async () => {
      tree = Renderer.create(view('ink'));
    });
    expect(
      tree.root
        .findAllByType(Svg)
        .filter(node => node.props.testID === 'header-accent-shadow'),
    ).toHaveLength(1);
    await act(async () => tree.update(view('clay')));
    expect(
      tree.root.findAllByProps({ testID: 'header-accent-shadow' }).length,
    ).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it.each([undefined, 0, 100])(
    '主题色渐变在新建或已有对话（滚动量 %s）常驻且独立于滚动模糊',
    async offset => {
      let tree!: Renderer.ReactTestRenderer;
      await act(async () => {
        tree = Renderer.create(
          <ThemeProvider mode="light" accent="clay">
            <HeaderBackdrop
              scrollY={
                offset === undefined ? undefined : new Animated.Value(offset)
              }
              topInset={62}
              navHeight={52}
            />
          </ThemeProvider>,
        );
      });
      try {
        const tint = tree.root.findByProps({
          testID: 'header-accent-backdrop',
        });
        expect(tint.props.pointerEvents).toBe('none');
        let ancestor = tint.parent;
        while (ancestor) {
          expect(ancestor.props.testID).not.toBe('header-backdrop');
          ancestor = ancestor.parent;
        }
        expect(
          tree.root.findAllByProps({ testID: 'header-accent-shadow' }).length,
        ).toBeGreaterThan(0);
        if (offset === undefined)
          expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
      } finally {
        await act(async () => tree.unmount());
      }
    },
  );

  it('页头使用当前页面背景色打底，尾部沿相同颜色渐隐', async () => {
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <ThemeProvider mode="light" accent="ink">
          <HeaderBackdrop
            scrollY={new Animated.Value(0)}
            topInset={24}
            navHeight={56}
          />
        </ThemeProvider>,
      );
    });
    const tint = tree.root.findByProps({ testID: 'header-background-tint' });
    const children = tint.props.children;
    /*
      tint 的背景色现在是「StyleSheet 里的 flex + 内联颜色」的数组，
      直接读 .backgroundColor 会拿到 undefined —— 用 flatten 取合并后的值。
    */
    const tintColor = StyleSheet.flatten(children[0].props.style).backgroundColor;
    expect(tintColor).toBeTruthy();
    expect(children[1].props.color).toBe(tintColor);
    const stops = tree.root
      .findByProps({ testID: 'header-color-fade' })
      .findAllByType(Stop);
    expect(stops[0].props.stopOpacity).toBe(1);
    expect(stops.at(-1)!.props.stopOpacity).toBe(0);
    stops.forEach(stop => expect(stop.props.stopColor).toBe(tintColor));
    await act(async () => tree.unmount());
  });

  it('转场期间不挂原生模糊采样，避免新旧页面被一起带入', async () => {
    let tree!: Renderer.ReactTestRenderer;
    const scrollY = new Animated.Value(0);
    await act(async () => {
      tree = Renderer.create(
        <HeaderEffectsContext.Provider value={false}>
          <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />
        </HeaderEffectsContext.Provider>,
      );
    });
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

  it('静态页头保留渐变，不启动滚动背景模糊', async () => {
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(<HeaderBackdrop topInset={24} navHeight={56} />);
    });
    expect(
      tree.root
        .findAllByType(Svg)
        .filter(node => node.props.testID === 'header-accent-shadow'),
    ).toHaveLength(1);
    expect(
      tree.root.findAllByProps({ testID: 'header-backdrop' }),
    ).toHaveLength(0);
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  it('滚动后仍以相同的整页裁切绘制背景图，并用不透明底色隔离正文', async () => {
    const scrollY = new Animated.Value(0);
    const source = {
      uri: 'file:///background.jpg',
      width: 393,
      height: 852,
      opacity: 0.37,
    };
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <HeaderBackdrop
          scrollY={scrollY}
          topInset={59}
          navHeight={100}
          backgroundSource={source}
        />,
      );
    });
    try {
      await act(async () => scrollY.setValue(100));
      const frame = tree.root.findByProps({ testID: 'header-backdrop' });
      // 遮罩常驻：标题容器不再整体淡入淡出，正文不会因一帧延迟穿出。
      expect(StyleSheet.flatten(frame.props.style).opacity).toBeUndefined();
      const wallpaper = tree.root.findByProps({
        testID: 'header-wallpaper-backdrop',
      });
      const image = wallpaper.findByType(SvgImage);
      expect(image.props.href).toEqual({ uri: source.uri });
      expect(image.props.width).toBe(393);
      expect(image.props.height).toBe(852);
      expect(image.props.opacity).toBe(0.37);
      expect(image.props.preserveAspectRatio).toBe('xMidYMid slice');
      expect(
        wallpaper
          .findAllByType(Rect)
          .some(rect => rect.props.fill && !rect.props.fill.startsWith('url(')),
      ).toBe(true);
      expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
      await act(async () => scrollY.setValue(0));
      expect(
        tree.root.findByProps({ testID: 'header-wallpaper-backdrop' }),
      ).toBe(wallpaper);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('顶部渐隐隔离正文采样，滚动时保持主题渐变与干净底色', async () => {
    jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(true);
    const scrollY = new Animated.Value(0);
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(
        <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />,
      );
    });
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
    await act(async () => scrollY.setValue(1));
    expect(tree.root.findAllByType('MockBlur' as never)).toHaveLength(0);
    expect(tree.root.findAllByType('MockMask' as never)).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'header-accent-shadow' }),
    ).not.toHaveLength(0);
    const frame = tree.root.findByProps({ testID: 'header-backdrop' });
    const style = StyleSheet.flatten(frame.props.style);
    // 底色遮罩在 offset 0 就存在，滚动只负责让模糊淡入。
    expect(
      tree.root.findAllByProps({ testID: 'header-background-tint' }).length,
    ).toBeGreaterThan(0);
    expect(style.opacity).toBeUndefined();
    await act(async () => scrollY.setValue(46));
    expect(
      tree.root.findAllByProps({ testID: 'header-background-tint' }).length,
    ).toBeGreaterThan(0);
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
        <HeaderBackdrop
          scrollY={scrollY}
          topInset={24}
          navHeight={56}
          fadeTopOffset={-16}
          fadeHeight={24}
        />,
      );
    });
    const style = StyleSheet.flatten(
      tree.root.findByProps({ testID: 'header-backdrop' }).props.style,
    );
    // 24 + 56 - 16 + 24 = 88：只比导航行底多 8dp
    expect(style.height).toBe(24 + 56 + 8);
    const fade = tree.root
      .findAllByType(Svg)
      .find(node => node.props.testID === 'header-color-fade');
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
        <HeaderBackdrop
          scrollY={scrollY}
          topInset={24}
          navHeight={56}
          fadeTopOffset={-29.5}
        />,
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
      tree = Renderer.create(
        <HeaderBackdrop scrollY={scrollY} topInset={24} navHeight={56} />,
      );
    });
    const style = StyleSheet.flatten(
      tree.root.findByProps({ testID: 'header-backdrop' }).props.style,
    );
    expect(style.height).toBe(24 + 56 + 64);
    await act(async () => tree.unmount());
  });
});
