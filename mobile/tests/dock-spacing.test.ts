import { DOCK_BOTTOM_GAP, dockBottomPadding, floatingBottomGap } from '../src/ui/dock-spacing';
import { dock } from '../src/ui/theme';

describe('dock 离屏幕底的距离', () => {
  it('增加内距后仍为按钮保留 52dp 的高度', () => {
    expect(dock.height).toBe(84);
    expect(dock.padding).toBe(16);
    expect(dock.height - dock.padding * 2).toBe(dock.fab);
  });
  it('基准距离 = gap + lift，与 dock 尺寸同源', () => {
    expect(DOCK_BOTTOM_GAP).toBe(dock.gap + dock.lift);
  });

  it.each(['android', 'ios'] as const)('%s 保留「导航区 + 基准距离」的完整让位', os => {
    expect(dockBottomPadding(0, os)).toBe(DOCK_BOTTOM_GAP);
    expect(dockBottomPadding(31, os)).toBe(31 + DOCK_BOTTOM_GAP);
  });

  it('鸿蒙根容器不再让导航区，dock 与输入卡片共用完整间距', () => {
    expect(dockBottomPadding(31, 'harmony')).toBe(31 + floatingBottomGap());
  });

  it('鸿蒙手势区为零时保留完整浮动间距', () => {
    expect(dockBottomPadding(0, 'harmony')).toBe(DOCK_BOTTOM_GAP);
  });

  it('缩放后 dock 与输入卡片仍使用同一档间距', () => {
    const scaled = { gap: 10, lift: 9 };
    expect(dockBottomPadding(31, 'harmony', scaled)).toBe(31 + floatingBottomGap(scaled));
  });

  it('两种平台都不会返回负数', () => {
    for (const os of ['ios', 'android', 'harmony']) {
      expect(dockBottomPadding(0, os)).toBeGreaterThanOrEqual(0);
    }
  });
});
