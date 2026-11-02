/**
 * [INPUT]: 依赖 ThemeProvider 的明暗过渡实现与 palettes 的底色。
 * [OUTPUT]: 覆盖「切换明暗时挂出旧底色遮罩、500ms 淡出、结束后移除」。
 * [POS]: 明暗切换渐变的回归；漏掉就会退回到瞬间换色（硬切）。
 * [PROTOCOL]: 遮罩颜色必须取自切换前的主题，不能取新主题——
 *             取新主题等于自己盖住自己，用户什么都看不到。
 */

import React from 'react';
import { Animated, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import {
  ACCENTS,
  darkPalette,
  lightPalette,
  withAccent,
  withPrimary,
  type AccentName,
} from '../src/ui/palettes';
import {
  ACCENT_FADE_STEP_MS,
  THEME_FADE_MS,
  ThemeProvider,
  useTheme,
} from '../src/ui/ThemeProvider';

type Mode = 'light' | 'dark';

/** 把底色渲染到一个 testID 上，用来确认主题真的换了。 */
function Probe(): React.JSX.Element {
  const theme = useTheme();
  return <View testID="probe" style={{ backgroundColor: theme.color.bg }} />;
}

function Harness({
  mode,
  accent = 'ink',
  motionReduced = false,
}: {
  mode: Mode;
  accent?: AccentName;
  motionReduced?: boolean;
}): React.JSX.Element {
  return (
    <ThemeProvider mode={mode} accent={accent} motionReduced={motionReduced}>
      <Probe />
    </ThemeProvider>
  );
}

/** 读探针的底色；换主题色时用它判断插值到了哪一步。 */
function probeBg(tree: ReactTestRenderer.ReactTestRenderer): string {
  const node = tree.root.findAll(item => item.props.testID === 'probe')[0];
  const style = Array.isArray(node.props.style)
    ? Object.assign({}, ...node.props.style.filter(Boolean))
    : node.props.style;
  return style?.backgroundColor as string;
}

/** 取遮罩的颜色。遮罩是 testID 为 theme-fade 的节点。 */
function fadeColor(tree: ReactTestRenderer.ReactTestRenderer): string | undefined {
  const node = tree.root.findAll(item => item.props.testID === 'theme-fade')[0];
  if (!node) return undefined;
  const style = Array.isArray(node.props.style)
    ? Object.assign({}, ...node.props.style.filter(Boolean))
    : node.props.style;
  return style?.backgroundColor;
}

function fadeOpacity(tree: ReactTestRenderer.ReactTestRenderer): unknown {
  const node = tree.root.findAll(item => item.props.testID === 'theme-fade')[0];
  const style = Array.isArray(node.props.style)
    ? Object.assign({}, ...node.props.style.filter(Boolean))
    : node.props.style;
  // 传进来的是 Animated.Value，读它当前的数值
  const opacity = style?.opacity as { __getValue?: () => number } | number | undefined;
  return typeof opacity === 'object' && opacity?.__getValue ? opacity.__getValue() : opacity;
}

/**
 * 拦下 timing，让动画停在起点。
 *
 * setup-animated 把 timing 改成「立刻跳到终值」，动画一开就结束、
 * 遮罩随即被移除，中间态抓不到。这里换成一个不回调的 start。
 */
function holdAnimation(): {
  timing: jest.SpyInstance;
  finish: () => void;
} {
  let done: ((result: { finished: boolean }) => void) | null = null;
  const timing = jest
    .spyOn(Animated, 'timing')
    .mockImplementation(((_value: unknown, _config: unknown) => ({
      start: (callback?: (result: { finished: boolean }) => void) => {
        done = callback ?? null;
      },
      stop: () => undefined,
      reset: () => undefined,
    })) as never);
  return {
    timing,
    finish: () => done?.({ finished: true }),
  };
}

let mounted: ReactTestRenderer.ReactTestRenderer[] = [];

async function mount(node: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  mounted.push(tree);
  return tree;
}

afterEach(() => {
  ReactTestRenderer.act(() => {
    for (const tree of mounted) tree.unmount();
  });
  mounted = [];
  jest.restoreAllMocks();
});

describe('明暗切换的渐变', () => {
  it('时长就是 0.5 秒', () => {
    expect(THEME_FADE_MS).toBe(500);
  });

  it('切到浅色时盖一层深色底，按 0.5 秒淡出', async () => {
    const held = holdAnimation();
    const tree = await mount(<Harness mode="dark" />);

    // 首帧只记录，不播过渡
    expect(held.timing).not.toHaveBeenCalled();
    expect(fadeColor(tree)).toBeUndefined();

    await ReactTestRenderer.act(async () => {
      tree.update(<Harness mode="light" />);
    });

    // 遮罩是「切之前」的底色
    // 底色现在随主题色算出来，断言用同一个函数算出的值
    expect(fadeColor(tree)).toBe(withAccent(darkPalette, 'dark', 'ink').bg);
    // 起始不透明，才好盖住瞬间换成的新界面
    expect(fadeOpacity(tree)).toBe(1);

    expect(held.timing).toHaveBeenCalledTimes(1);
    const config = held.timing.mock.calls[0][1] as { toValue: number; duration: number };
    expect(config.toValue).toBe(0);
    expect(config.duration).toBe(THEME_FADE_MS);

    await ReactTestRenderer.act(async () => {
      held.finish();
    });
    expect(fadeColor(tree)).toBeUndefined();
  });

  it('切回深色时盖的是浅色底', async () => {
    holdAnimation();
    const tree = await mount(<Harness mode="light" />);
    await ReactTestRenderer.act(async () => {
      tree.update(<Harness mode="dark" />);
    });
    expect(fadeColor(tree)).toBe(withAccent(lightPalette, 'light', 'ink').bg);
  });

  it('换主题色不挂遮罩，改为逐帧插值（中途不会黑屏）', async () => {
    jest.useFakeTimers();
    const held = holdAnimation();
    const tree = await mount(<Harness mode="dark" accent="green" />);
    const before = probeBg(tree);

    await ReactTestRenderer.act(async () => {
      tree.update(<Harness mode="dark" accent="violet" />);
    });

    /*
      换色不盖旧底色：以前那种「一层旧底淡出」在深色主题下等于整屏发黑，
      用户看到的是先黑屏再亮起。现在要求整页始终是界面本身，
      只是颜色一帧一帧地走。
    */
    expect(fadeColor(tree)).toBeUndefined();
    expect(held.timing).not.toHaveBeenCalled();
    // 第一帧仍是旧色，避免「先跳到新色再回来」
    expect(probeBg(tree)).toBe(before);

    const targetBg = withPrimary(darkPalette, 'dark', ACCENTS.violet.dark).bg;
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(ACCENT_FADE_STEP_MS * 6);
    });
    const middle = probeBg(tree);
    // 中途既不是起点也不是终点，说明确实在插值
    expect(middle).not.toBe(before);
    expect(middle).not.toBe(targetBg);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(ACCENT_FADE_STEP_MS * 8);
    });
    expect(probeBg(tree)).toBe(targetBg);
    jest.useRealTimers();
  });

  it('主题色与明暗同时切换，以明暗过渡为准', async () => {
    const held = holdAnimation();
    const tree = await mount(<Harness mode="dark" accent="green" />);

    await ReactTestRenderer.act(async () => {
      tree.update(<Harness mode="light" accent="amber" />);
    });

    // 明暗跨度大，仍用旧底色遮罩；颜色不逐帧插值
    expect(held.timing).toHaveBeenCalledTimes(1);
    expect(fadeColor(tree)).toBe(withAccent(darkPalette, 'dark', 'green').bg);
  });

  it('精简动效下换主题色也直接换，不挂遮罩', async () => {
    const held = holdAnimation();
    const tree = await mount(<Harness mode="dark" accent="green" motionReduced />);
    await ReactTestRenderer.act(async () => {
      tree.update(<Harness mode="dark" accent="violet" motionReduced />);
    });
    expect(fadeColor(tree)).toBeUndefined();
    expect(held.timing).not.toHaveBeenCalled();
  });

  it('精简动效下直接换色，不挂遮罩', async () => {
    const held = holdAnimation();
    const tree = await mount(<Harness mode="dark" motionReduced />);
    await ReactTestRenderer.act(async () => {
      tree.update(<Harness mode="light" motionReduced />);
    });
    expect(fadeColor(tree)).toBeUndefined();
    expect(held.timing).not.toHaveBeenCalled();
  });

});
