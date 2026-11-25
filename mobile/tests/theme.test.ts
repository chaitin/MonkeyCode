/**
 * [INPUT]: 依赖 palettes 的两套调色板与 ThemeProvider 的 resolveMode。
 * [OUTPUT]: 保证深浅两套令牌键集合一致、正文对比度达标、外观偏好解析正确。
 * [POS]: 视觉基座的回归；键集合不一致会让 useStyles 的缓存串色。
 * [PROTOCOL]: 令牌契约见 docs/UI-REFACTOR-PLAN.md §P0。
 */

import {
  ACCENTS,
  darkPalette,
  lightPalette,
  withAccent,
  withPrimary,
} from '../src/ui/palettes';
import { resolveMode } from '../src/ui/ThemeProvider';

/** 相对亮度（WCAG 2.1）。 */
function luminance(hex: string): number {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map(c => c + c)
          .join('')
      : clean;
  const channels = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map(c =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [light, dark] = la > lb ? [la, lb] : [lb, la];
  return (light + 0.05) / (dark + 0.05);
}

/** HSL 饱和度（0-100）。色相分辨力只看饱和，明度差再多也补不回来。 */
function saturation(hex: string): number {
  const full = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map(
    i => parseInt(full.slice(i, i + 2), 16) / 255,
  );
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const l = (max + min) / 2;
  return ((max - min) / (1 - Math.abs(2 * l - 1))) * 100;
}

describe('调色板', () => {
  it('深色选中背景与卡片有明确色差，文字保持可读', () => {
    for (const accent of Object.keys(ACCENTS) as Array<keyof typeof ACCENTS>) {
      const themed = withAccent(darkPalette, 'dark', accent);
      expect([accent, contrast(themed.selected, themed.card) >= 1.5]).toEqual([
        accent,
        true,
      ]);
      expect([accent, contrast(themed.text, themed.selected) >= 4.5]).toEqual([
        accent,
        true,
      ]);
      expect([
        accent,
        contrast(themed.text, themed.cardPressed) >= 4.5,
      ]).toEqual([accent, true]);
    }
  });
  it('暗色 dock 跟随主题色染色，保持玻璃透明度；浅色不变', () => {
    const clay = withAccent(darkPalette, 'dark', 'clay');
    const blue = withAccent(darkPalette, 'dark', 'blue');
    expect(clay.dockGlass).not.toBe(darkPalette.dockGlass);
    expect(clay.dockGlass).not.toBe(blue.dockGlass);
    expect(clay.dockGlass).toMatch(/^rgba\(\d+,\d+,\d+,0\.68\)$/);
    expect(withAccent(lightPalette, 'light', 'clay').dockGlass).toBe(
      lightPalette.dockGlass,
    );
  });
  it('深浅两套键集合完全一致', () => {
    expect(Object.keys(darkPalette).sort()).toEqual(
      Object.keys(lightPalette).sort(),
    );
  });

  it('正文与次级文字在各自底色上达到 4.5:1', () => {
    for (const palette of [darkPalette, lightPalette]) {
      expect(contrast(palette.text, palette.bg)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(palette.textSecondary, palette.bg),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('状态色在底色上可读', () => {
    for (const palette of [darkPalette, lightPalette]) {
      expect(contrast(palette.danger, palette.bg)).toBeGreaterThanOrEqual(3);
      expect(contrast(palette.success, palette.bg)).toBeGreaterThanOrEqual(3);
      expect(contrast(palette.warning, palette.bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it('语法配色在代码底色上可读', () => {
    const keys = [
      'syntaxComment',
      'syntaxString',
      'syntaxNumber',
      'syntaxKeyword',
      'syntaxType',
      'syntaxFunction',
      'syntaxTag',
      'syntaxAttr',
      'syntaxOperator',
    ] as const;
    for (const palette of [darkPalette, lightPalette]) {
      for (const key of keys) {
        // 带上键名断言，失败时能直接看出是哪一档颜色
        expect([key, contrast(palette[key], palette.codeBg) >= 3]).toEqual([
          key,
          true,
        ]);
      }
    }
  });

  it('主按钮反白文字与主色对比达标', () => {
    for (const palette of [darkPalette, lightPalette]) {
      expect(
        contrast(palette.primaryForeground, palette.primary),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('执行过程卡片与引用块是半透明表面，透出背后的对话背景（T33）', () => {
    /** rgba 里的 alpha 分量（0–1） */
    const alphaOf = (value: string): number => {
      const match = /^rgba\([^)]*?([\d.]+)\)$/.exec(value);
      return match ? Number(match[1]) : 1;
    };
    for (const [name, palette] of [
      ['dark', darkPalette],
      ['light', lightPalette],
    ] as const) {
      for (const key of ['processCardBg', 'markdownQuoteBg'] as const) {
        const alpha = alphaOf(palette[key]);
        // 既有颜色又能透出底图：太不透明等于实心板，太低就等于没画
        expect([name, key, alpha > 0.03 && alpha < 0.95]).toEqual([
          name,
          key,
          true,
        ]);
      }
    }
  });

  it('换主题色后引用块仍保持同样的半透明度', () => {
    const themed = withAccent(darkPalette, 'dark', 'blue');
    const alpha = /^rgba\([^)]*?([\d.]+)\)$/.exec(themed.markdownQuoteBg);
    expect(alpha).not.toBeNull();
    expect(Number(alpha![1])).toBeCloseTo(0.12, 2);
  });

  it('所有色值都是可解析的十六进制或 rgba', () => {
    for (const value of Object.values(darkPalette)) {
      expect(value).toMatch(/^(#[0-9a-fA-F]{3,8}|rgba?\([\d.,\s]+\))$/);
    }
  });
});

describe('主题色', () => {
  it('九个预设都有深浅两版，且深色版在深底上可读', () => {
    for (const accent of Object.values(ACCENTS)) {
      expect(accent.dark).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(accent.light).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(contrast(accent.dark, darkPalette.bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it('浅色版在浅底上可做正文与主按钮底色', () => {
    for (const accent of Object.values(ACCENTS)) {
      expect(contrast(accent.light, lightPalette.bg)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('除墨色外饱和度不低于 65%，否则选色页分不出色相', () => {
    for (const [key, accent] of Object.entries(ACCENTS)) {
      if (key === 'ink') continue;
      expect([key, saturation(accent.dark) >= 65]).toEqual([key, true]);
      expect([key, saturation(accent.light) >= 65]).toEqual([key, true]);
    }
  });

  it('墨色下层次仍是灰阶，但底色会随主色微调', () => {
    const themed = withAccent(darkPalette, 'dark', 'ink');
    expect(themed.primary).toBe(ACCENTS.ink.dark);
    // 墨色的主色就是灰白，混出来的层次与原色板几乎一致
    expect(contrast(themed.text, themed.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(themed.card, themed.bg)).toBeGreaterThan(1.2);
  });

  /** 两个色值之间最大的单通道差（0–255）。人眼在这个尺度上判断「看得出区别」。 */
  function channelGap(a: string, b: string): number {
    const read = (hex: string): number[] => {
      const clean = hex.replace('#', '');
      return [0, 2, 4].map(i => parseInt(clean.slice(i, i + 2), 16));
    };
    const [ca, cb] = [read(a), read(b)];
    return Math.max(...ca.map((value, i) => Math.abs(value - cb[i])));
  }

  it('浅色主题：填充面是纯白，页面底明显压深一档', () => {
    for (const accent of Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]) {
      const themed = withAccent(lightPalette, 'light', accent);
      // 组件填充是纯白，白块落在染色底上才有「分块」的观感
      expect([accent, themed.card]).toEqual([accent, '#ffffff']);
      // 弹层面板跟着页面底走：弹窗背景与主界面同一个颜色
      expect([accent, themed.bgSubtle]).toEqual([accent, themed.bg]);
      /*
        底色只染主色 3%：再低就退化成纯白底、看不出换过主题色；
        再高页面发闷、白卡片显得刺眼。
      */
      const ratio = contrast(themed.bg, '#ffffff');
      expect([accent, ratio >= 1.05]).toEqual([accent, true]);
      expect([accent, ratio <= 1.15]).toEqual([accent, true]);
    }
  });

  it('输入框底色与页面底有明显色差', () => {
    // bgSubtle 在浅色主题下与页面同值，输入框曾因此「融进背景」
    for (const mode of ['light', 'dark'] as const) {
      for (const accent of Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]) {
        const themed = withAccent(
          mode === 'light' ? lightPalette : darkPalette,
          mode,
          accent,
        );
        expect([mode, accent, channelGap(themed.fieldBg, themed.bg) >= 8]).toEqual([
          mode,
          accent,
          true,
        ]);
      }
    }
  });

  it('浅色按下态是在表面上再叠 12% 主色', () => {
    for (const accent of Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]) {
      const themed = withAccent(lightPalette, 'light', accent);
      /*
        12% 是能一眼看出「按下去了」、又还留着主色相的那一档。
        再往上是灰块（叠文字色）的观感，再往下就只剩一点点泛色。
        区间取 22~34 级。
      */
      const onCard = channelGap(themed.cardPressed, themed.card);
      expect([accent, onCard >= 22]).toEqual([accent, true]);
      expect([accent, onCard <= 34]).toEqual([accent, true]);
      const onBg = channelGap(themed.bgPressed, themed.bg);
      expect([accent, onBg >= 22]).toEqual([accent, true]);
      expect([accent, onBg <= 34]).toEqual([accent, true]);
    }
  });

  it('深色按下态仍然明显（明暗方向叠得更重）', () => {
    for (const accent of Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]) {
      const themed = withAccent(darkPalette, 'dark', accent);
      expect([
        accent,
        channelGap(themed.cardPressed, themed.card) >= 15,
      ]).toEqual([accent, true]);
      expect([accent, channelGap(themed.bgPressed, themed.bg) >= 15]).toEqual([
        accent,
        true,
      ]);
    }
  });

  it('任意自定义主色都能算出一整套表面（为调色盘预留）', () => {
    // 不在九宫格里取的一支深紫
    const themed = withPrimary(darkPalette, 'dark', '#2b1b6b');
    expect(themed.primary).toBe('#2b1b6b');
    expect(themed.bg).not.toBe(darkPalette.bg);
    expect(themed.card).not.toBe(darkPalette.card);
    // 深主色上必须给浅字，否则就是黑字压深紫
    expect(themed.primaryForeground).toBe('#faf9f7');
    expect(
      contrast(themed.primaryForeground, themed.primary),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('国事通扫码按钮与步骤圆点共用红底白字，链接仍用原始品牌红', () => {
    const override = jest.replaceProperty(require('../src/oem'), 'OEM', { accent: '#EE1C25' });
    try {
      for (const mode of ['light', 'dark'] as const) {
        const colors = withPrimary(mode === 'light' ? lightPalette : darkPalette, mode, '#EE1C25');
        expect(colors.primary).toBe('#db1a22');
        expect(colors.primaryPressed).toBe(colors.primary);
        expect(colors.primaryForeground).toBe('#ffffff');
        expect(contrast(colors.primary, colors.primaryForeground)).toBeGreaterThanOrEqual(5);
        expect(colors.link).toBe('#EE1C25');
      }
    } finally { override.restore(); }
  });

  it('浅色主色自动配深色前景，与当前主题无关', () => {
    // 深色主题下选一个浅黄：不能因为「现在是深色主题」就给它黑字
    const themed = withPrimary(darkPalette, 'dark', '#f5e6a8');
    expect(
      contrast(themed.primaryForeground, themed.primary),
    ).toBeGreaterThanOrEqual(4.5);
    const light = withPrimary(lightPalette, 'light', '#f5e6a8');
    expect(light.primaryForeground).toBe(themed.primaryForeground);
  });

  it('解析不了的色值不崩，退回灰阶', () => {
    const themed = withPrimary(darkPalette, 'dark', 'not-a-color');
    expect(themed.bg).toBe(darkPalette.bg);
    expect(themed.card).toBe(darkPalette.bg);
  });

  it('换主题色时背景、面板与卡片一起跟着变', () => {
    const themed = withAccent(darkPalette, 'dark', 'blue');
    expect(themed.primary).toBe(ACCENTS.blue.dark);
    // 层次不再是死灰色：底色、面板底、卡片底都带一点主题色
    expect(themed.bg).not.toBe(darkPalette.bg);
    expect(themed.bgSubtle).not.toBe(darkPalette.bgSubtle);
    expect(themed.card).not.toBe(darkPalette.card);
    // 文字与线不变，只动表面
    expect(themed.text).toBe(darkPalette.text);
    expect(themed.border).toBe(darkPalette.border);
  });
});

describe('resolveMode', () => {
  it('显式 light/dark 覆盖系统', () => {
    expect(resolveMode('light', 'dark')).toBe('light');
    expect(resolveMode('dark', 'light')).toBe('dark');
  });

  it('follow 跟随系统', () => {
    expect(resolveMode('follow', 'light')).toBe('light');
    expect(resolveMode('follow', 'dark')).toBe('dark');
  });

  it('系统值缺失或 unspecified 时按深色', () => {
    expect(resolveMode('follow', null)).toBe('dark');
    expect(resolveMode('follow', undefined)).toBe('dark');
    expect(resolveMode('follow', 'unspecified')).toBe('dark');
  });
});
