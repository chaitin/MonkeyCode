/**
 * [INPUT]: 依赖 palettes 的两套调色板与本机偏好（store/ui）。
 * [OUTPUT]: ThemeProvider、useTheme()、useStyles() 与 resolvedMode 判定；明暗切换时整屏渐变。
 * [POS]: 颜色的运行时来源。所有读颜色的组件都从这里拿，不再直接读 theme.color。
 * [PROTOCOL]: 切换主题会让 useStyles 的缓存键变化，样式工厂重新执行并得到新样式；
 *             样式工厂必须是纯函数，同一个 (mode, accent) 只执行一次。
 */

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Easing,
  StyleSheet,
  useColorScheme,
  View,
  type ColorSchemeName,
} from 'react-native';

import {
  presetColor,
  DEFAULT_ACCENT,
  darkPalette,
  lightPalette,
  mix,
  withPrimary,
  type AccentName,
  type ResolvedMode,
} from './palettes';
import { makeTheme, makeThemeWithPrimary, type Theme } from './theme';
import { DEFAULT_DISPLAY_SCALE, type DisplayScale } from './scale';
import { OEM } from '../oem';

/** 偏好里的外观模式。follow 表示跟随系统。 */
export type ThemeMode = 'follow' | 'light' | 'dark';

/**
 * 明暗切换的整屏渐变时长。
 *
 * 颜色不能逐个插值：所有颜色都烘在 StyleSheet 里，改一个 token 会重建整张表，
 * 没有「中间值」可言。所以做法是切换瞬间就让界面变成新主题，
 * 再在上面盖一层旧底色的遮罩淡出——观感就是新界面从旧底色里浮现，
 * 与系统深色模式的整屏 crossfade 是同一回事。
 */
export const THEME_FADE_MS = 500;

/**
 * 换主题色时的插值步数与每步间隔。
 *
 * 12 步 × 约 42ms ≈ 500ms，与明暗过渡同一个时长。
 * 步数不能再少：色相变化小于 2% 时人眼看不出台阶，12 步刚好压住；
 * 也不能再多——每一帧都要重算全套样式，帧数越多越容易在低端机上掉帧。
 */
export const ACCENT_FADE_STEPS = 12;
export const ACCENT_FADE_STEP_MS = THEME_FADE_MS / ACCENT_FADE_STEPS;

export interface ThemeContextValue {
  theme: Theme;
  /** 偏好原值（含 follow） */
  mode: ThemeMode;
  /** 实际生效的模式 */
  resolved: ResolvedMode;
  accent: AccentName;
  /** 显示比例档位（theme.scale 是对应倍数） */
  displayScale: DisplayScale;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

/**
 * 把偏好 + 系统配色解析成实际模式。
 *
 * 系统配色可能是 null（部分 Android 机型、鸿蒙），此时按深色处理：
 * 原型以深色为主，猜错时深色的失败结果比浅色轻微。
 */
export function resolveMode(
  mode: ThemeMode,
  /** 系统配色；RN 的 ColorSchemeName 含 'unspecified'，且部分平台直接给 null */
  systemScheme?: ColorSchemeName | null,
): ResolvedMode {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemScheme === 'light' ? 'light' : 'dark';
}

export interface ThemeProviderProps {
  /** 偏好外观；不传则跟随系统 */
  mode?: ThemeMode;
  accent?: AccentName;
  /** 显示比例档位：小 70% / 中 85% / 大 100% */
  displayScale?: DisplayScale;
  /** 精简动效：开启后明暗切换直接换色，不做渐变 */
  motionReduced?: boolean;
  children: React.ReactNode;
}

export function ThemeProvider({
  mode: requestedMode = 'follow',
  accent = DEFAULT_ACCENT,
  displayScale = DEFAULT_DISPLAY_SCALE,
  motionReduced = false,
  children,
}: ThemeProviderProps): React.JSX.Element {
  const systemScheme = useColorScheme();
  const mode = OEM?.forceColorTheme ?? requestedMode;
  const resolved = resolveMode(mode, systemScheme);
  const targetPrimary = presetColor(OEM?.allowUserAccent === false ? DEFAULT_ACCENT : accent, resolved);

  /*
    当前「正在显示」的模式与主色。

    它不一定等于 props 推出的目标值：换主题色期间这里存的是插值出来的
    中间色，界面因此是**颜色本身在过渡**，而不是盖一层遮罩。
    明暗切换仍走遮罩（见下面 effect 的说明），那时这里直接跳到目标值。
  */
  const [shown, setShown] = useState<{ mode: ResolvedMode; primary: string }>(
    () => ({ mode: resolved, primary: targetPrimary }),
  );
  /** effect 里要读「现在的值」，又不想把 shown 放进依赖导致自触发 */
  const shownRef = useRef(shown);
  shownRef.current = shown;

  const theme = useMemo(
    () => makeThemeWithPrimary(shown.mode, shown.primary, accent, displayScale),
    [shown, accent, displayScale],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, mode, resolved, accent, displayScale }),
    [theme, resolved, accent, mode, displayScale],
  );

  const [fade, setFade] = useState<{
    from: string;
    anim: Animated.Value;
  } | null>(null);
  /** 第几次过渡；旧动画的回调不能清掉新一次刚挂上的遮罩 */
  const fadeRun = useRef(0);
  /** 首帧不播任何过渡：启动时没有「从哪个主题切过来」这回事 */
  const first = useRef(true);

  useEffect(() => {
    const current = shownRef.current;
    const isFirst = first.current;
    first.current = false;

    // 目标与当前一致：没事可做（首帧也走这里）
    if (current.mode === resolved && current.primary === targetPrimary) return;
    if (isFirst) {
      setShown({ mode: resolved, primary: targetPrimary });
      return;
    }

    /*
      明暗切换：颜色跨度太大，逐帧插值会让整页在几百毫秒里停留在「中间灰」，
      看起来像褪色。沿用原来的做法——直接换到新主题，再盖一层旧底色淡出，
      观感是新界面从旧底色里浮上来。
    */
    if (current.mode !== resolved) {
      const fromBg = withPrimary(
        current.mode === 'dark' ? darkPalette : lightPalette,
        current.mode,
        current.primary,
      ).bg;
      setShown({ mode: resolved, primary: targetPrimary });
      setFade(null);
      if (motionReduced) return;

      const run = ++fadeRun.current;
      const anim = new Animated.Value(1);
      setFade({ from: fromBg, anim });
      Animated.timing(anim, {
        toValue: 0,
        duration: THEME_FADE_MS,
        // 前段降得快：内容尽早露出来，整段又还是连续的渐变而不是硬切
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) return;
        if (fadeRun.current !== run) return;
        setFade(null);
      });
      return;
    }

    /*
      只换主题色：逐帧插值主色。

      以前这里也挂遮罩，结果整页先被旧底色（深色主题下几乎是黑）盖住再淡出，
      看起来像「先黑屏再亮起」。而换色时明暗没变，只有色相与色度在动，
      完全可以把相邻两帧的差别压到很小——所以直接算中间色，
      整页的表面颜色跟着一帧一帧走完。
    */
    if (motionReduced) {
      setShown({ mode: resolved, primary: targetPrimary });
      return;
    }

    const from = current.primary;
    const to = targetPrimary;
    let step = 0;
    const timer = setInterval(() => {
      step += 1;
      if (step >= ACCENT_FADE_STEPS) {
        clearInterval(timer);
        // 收尾要精确落在目标色上，插值到 1 时可能差一个取整
        setShown({ mode: resolved, primary: to });
        return;
      }
      setShown({
        mode: resolved,
        primary: mix(from, to, step / ACCENT_FADE_STEPS),
      });
    }, ACCENT_FADE_STEP_MS);
    return () => clearInterval(timer);
  }, [resolved, accent, targetPrimary, motionReduced]);

  return (
    <ThemeContext.Provider value={value}>
      <View style={styles.root}>
        {children}
        {fade ? (
          <Animated.View
            testID="theme-fade"
            pointerEvents="none"
            style={[
              styles.fade,
              { backgroundColor: fade.from, opacity: fade.anim },
            ]}
          />
        ) : null}
      </View>
    </ThemeContext.Provider>
  );
}

const styles = StyleSheet.create({
  /** 引出给过渡层定位：它要盖住整棵界面，包括铺到状态栏下面的部分 */
  root: { flex: 1 },
  fade: { ...StyleSheet.absoluteFillObject },
});

/** 没有 Provider 时的兜底：静态深色主题。 */
const FALLBACK: ThemeContextValue = {
  theme: makeTheme('dark'),
  mode: 'dark',
  resolved: 'dark',
  accent: DEFAULT_ACCENT,
  displayScale: DEFAULT_DISPLAY_SCALE,
};

/**
 * 取当前主题。
 *
 * 没有 ThemeProvider 时回退到静态深色主题，而不是抛错：
 * 图标、Toast 这类组件可能在 Provider 之外被渲染（测试里最常出现），
 * 让它们整棵树崩掉比缺一层主题严重得多。
 */
export function useTheme(): Theme {
  return (useContext(ThemeContext) ?? FALLBACK).theme;
}

/** 取主题上下文原文（需要 mode / resolved 时用）。 */
export function useThemeContext(): ThemeContextValue {
  return useContext(ThemeContext) ?? FALLBACK;
}

/**
 * 样式工厂缓存。
 *
 * 按 (mode, 实际主色, 显示比例) 分桶：同一套主题下所有组件共享同一个 StyleSheet，
 * 不随渲染重建。
 *
 * 键里必须带实际主色而不是 accent 名——换主题色时 accent 已经变了、
 * 但过渡期间显示的是插值出来的中间色，只按名字分桶会让中间色拿到
 * 旧样式，颜色根本不会动。比例同理：尺寸烘在样式里，漏了它切档时
 * 会继续用旧尺寸。
 */
type Factory = (theme: Theme) => unknown;
const cache = new Map<string, Map<Factory, unknown>>();

/** 桶太多说明切了很多次色：旧桶不会再被命中，整体清掉 */
const MAX_BUCKETS = 64;

function stylesFor<T>(theme: Theme, factory: (theme: Theme) => T): T {
  const key = `${theme.mode}:${theme.color.primary}:${theme.displayScale}`;
  let bucket = cache.get(key);
  if (!bucket) {
    if (cache.size >= MAX_BUCKETS) cache.clear();
    bucket = new Map();
    cache.set(key, bucket);
  }
  const hit = bucket.get(factory as Factory);
  if (hit !== undefined) return hit as T;
  const made = factory(theme);
  bucket.set(factory as Factory, made);
  return made;
}

/**
 * 把 `StyleSheet.create` 工厂化。
 *
 * 用法：
 *   const makeStyles = (theme: Theme) => StyleSheet.create({ ... });
 *   function Screen() { const styles = useStyles(makeStyles); }
 *
 * 工厂必须是模块级常量：每次渲染新建函数会让缓存永远命不中。
 */
export function useStyles<T>(factory: (theme: Theme) => T): T {
  const theme = useTheme();
  return stylesFor(theme, factory);
}

/** 测试用：清空缓存，避免上一个用例的主题串到下一个。 */
export function resetStyleCacheForTests(): void {
  cache.clear();
}
