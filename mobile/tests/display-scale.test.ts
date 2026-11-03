/**
 * [INPUT]: 依赖 ui/scale 的档位定义与 ui/theme 的派生结果。
 * [OUTPUT]: 覆盖三档比例、默认档、脏数据兜底、字号下限与各尺寸的缩放关系。
 * [POS]: 显示比例的回归；比例错了会让整屏字号或页头留白一起错位。
 * [PROTOCOL]: 100% 是默认设计基准；不缩放 hairline 与 pill。
 */

import {
  DEFAULT_DISPLAY_SCALE,
  DISPLAY_SCALES,
  MIN_FONT_SIZE,
  asDisplayScale,
  displayScaleFactor,
  displayScaleLabel,
  scaleValues,
} from '../src/ui/scale';
import { font, makeTheme, radius, space } from '../src/ui/theme';

describe('显示比例档位', () => {
  it('三档是 85% / 100% / 115%，默认标准档', () => {
    expect(DISPLAY_SCALES.map(item => Math.round(item.factor * 100))).toEqual([85, 100, 115]);
    expect(DEFAULT_DISPLAY_SCALE).toBe('standard');
    expect(displayScaleFactor('compact')).toBe(0.85);
    expect(displayScaleFactor('standard')).toBe(1);
    expect(displayScaleFactor('large')).toBe(1.15);
  });

  it('磁盘上的脏数据回到默认档，不会让界面塌成 0', () => {
    expect(asDisplayScale('huge')).toBe('standard');
    expect(asDisplayScale(null)).toBe('standard');
    expect(asDisplayScale('compact')).toBe('compact');
  });

  it('档位有中文名', () => {
    expect(displayScaleLabel('compact')).toBe('小');
    expect(displayScaleLabel('standard')).toBe('标准');
    expect(displayScaleLabel('large')).toBe('大');
  });

  it('缩一组数值时保留指定键，其余按比例并受下限约束', () => {
    const out = scaleValues({ a: 20, b: 999, c: 4 }, 0.7, 2, ['b']);
    expect(out.a).toBe(14);
    expect(out.b).toBe(999);
    expect(out.c).toBe(3); // 2.8 按 0.5 取整到 3
    expect(scaleValues({ a: 20 }, 0.1, 5).a).toBe(5);
  });
});

describe('主题按比例派生', () => {
  const compact = makeTheme('dark', 'ink', 'compact');
  const standard = makeTheme('dark', 'ink', 'standard');
  const large = makeTheme('dark', 'ink', 'large');

  it('三档依次变大，字、间距、导航行与胶囊同步', () => {
    expect(compact.font.body).toBeLessThan(standard.font.body);
    expect(standard.font.body).toBeLessThan(large.font.body);
    expect(compact.space.md).toBeLessThan(standard.space.md);
    expect(standard.space.md).toBeLessThan(large.space.md);
    expect(compact.navHeight).toBeLessThan(standard.navHeight);
    expect(standard.navHeight).toBeLessThan(large.navHeight);
    expect(compact.dock.height).toBeLessThan(standard.dock.height);
    expect(standard.dock.height).toBeLessThan(large.dock.height);
    expect(compact.dockInset).toBeLessThan(standard.dockInset);
  });

  it('100% 就是改造前的取值，便于对照原设计', () => {
    expect(standard.font).toEqual(font);
    expect(standard.space).toEqual(space);
    expect(standard.radius).toEqual(radius);
    expect(standard.navHeight).toBe(56);
    expect(standard.titleBlock).toBe(46);
    expect(standard.gutter).toBe(space.lg);
  });

  it('发丝线与胶囊圆角不缩放：一个跟物理像素，一个是贴边圆弧', () => {
    expect(compact.hairline).toBe(1);
    expect(compact.radius.pill).toBe(radius.pill);
    expect(large.radius.pill).toBe(radius.pill);
  });

  it('85% 时最小字号仍可读', () => {
    expect(compact.font.micro).toBeGreaterThanOrEqual(MIN_FONT_SIZE);
    expect(compact.font.micro).toBeLessThan(large.font.micro);
  });

  it('比例同时写进主题，供图标等自行换算的地方读取', () => {
    expect(compact.scale).toBe(0.85);
    expect(standard.scale).toBe(1);
    expect(large.displayScale).toBe('large');
  });
});
