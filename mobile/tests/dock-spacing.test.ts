import { DOCK_BOTTOM_GAP, dockBottomPadding } from '../src/ui/dock-spacing';
import { dock } from '../src/ui/theme';

describe('dock 离屏幕底的距离', () => {
  it('基准距离 = gap + lift，与 dock 尺寸同源', () => {
    expect(DOCK_BOTTOM_GAP).toBe(dock.gap + dock.lift);
  });

  it.each(['android', 'ios'] as const)('%s 保留「导航区 + 基准距离」的完整让位', os => {
    expect(dockBottomPadding(0, os)).toBe(DOCK_BOTTOM_GAP);
    expect(dockBottomPadding(31, os)).toBe(31 + DOCK_BOTTOM_GAP);
  });

  it('鸿蒙取一半：真机 insets.bottom 31 → 26.5', () => {
    expect(dockBottomPadding(31, 'harmony')).toBeCloseTo(26.5);
    expect(dockBottomPadding(31, 'harmony')).toBeCloseTo((31 + DOCK_BOTTOM_GAP) / 2);
  });

  it('鸿蒙手势区为零时也只剩半份基准距离', () => {
    expect(dockBottomPadding(0, 'harmony')).toBe(DOCK_BOTTOM_GAP / 2);
  });

  it('两种平台都不会返回负数', () => {
    for (const os of ['ios', 'android', 'harmony']) {
      expect(dockBottomPadding(0, os)).toBeGreaterThanOrEqual(0);
    }
  });
});
