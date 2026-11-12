import { composerHandOffset, composerPinnedLayout } from '../src/ui/app-design';
import { makeTheme } from '../src/ui/theme';

const SIDE_INSET = makeTheme('dark').space.lg;

function layout(
  currentHeight: number,
  targetHeight: number,
  targetOriginY: number,
) {
  return composerPinnedLayout({
    currentOriginX: 12,
    targetOriginX: 12,
    currentOriginY: 700,
    targetOriginY,
    currentWidth: 380,
    targetWidth: 380,
    currentHeight,
    targetHeight,
  } as Parameters<typeof composerPinnedLayout>[0]);
}
it('keyboard-only movement immediately follows the new available bottom edge', () => {
  const value = layout(100, 100, 420);
  expect(value.initialValues.originY).toBe(420);
  expect(value.animations.originY).toBe(420);
});
it.each([12, 100, 200])(
  '布局动画不再承担横向位移（起点即终点），握姿位移另有实现',
  currentOriginX => {
    const value = composerPinnedLayout({
      currentOriginX,
      targetOriginX: 300,
      currentOriginY: 700,
      targetOriginY: 420,
      currentWidth: 620,
      targetWidth: 620,
      currentHeight: 100,
      targetHeight: 100,
    } as Parameters<typeof composerPinnedLayout>[0]);
    // originX 恒等于目标值：横向位移由 ComposerSurface 的 translateX 显式完成。
    expect(value.initialValues.originX).toBe(300);
    expect(value.animations.originX).toBe(300);
    // 纵向立即跟随键盘，不延迟。
    expect(value.initialValues.originY).toBe(420);
    expect(value.animations.originY).toBe(420);
  },
);

describe('握姿位移', () => {
  // 单侧留白与正文同宽（标准档 24），卡片上限 620。
  it.each([
    // [hand, frameWidth, offset]
    [1, 402, 0], // 窄屏：永远不偏移
    [2, 402, 0],
    [16, 1000, 0], // 未知握姿：居中
    [0, 1000, 0],
    [3, 1000, 0], // 双手：居中
    [1, 1000, -166], // (1000-48-620)/2 = 166
    [2, 1000, 166],
    [1, 668, 0], // 刚好没有余量
    [2, 668, 0],
    [1, 760, -46], // (760-48-620)/2 = 46
  ])('握姿 %s、容器宽 %s 时位移 %s', (hand, frameWidth, offset) => {
    expect(
      composerHandOffset(hand as number, frameWidth as number, SIDE_INSET),
    ).toBe(offset);
  });
});
it('composer expansion starts and ends on the same bottom edge', () => {
  const value = layout(48, 136, 650);
  expect(
    Number(value.initialValues.originY) + Number(value.initialValues.height),
  ).toBe(786);
  expect(
    Number(value.animations.originY) + Number(value.animations.height),
  ).toBe(786);
});
it('composer collapse stays pinned to the bottom of its resized parent', () => {
  const value = layout(136, 48, 0);
  expect(value.initialValues.originY).toBe(-88);
  expect(
    Number(value.initialValues.originY) + Number(value.initialValues.height),
  ).toBe(48);
  expect(
    Number(value.animations.originY) + Number(value.animations.height),
  ).toBe(48);
});
it('keyboard movement and expansion start at the new keyboard boundary', () => {
  const value = layout(48, 136, 320);
  expect(value.initialValues.originY).toBe(408);
  expect(
    Number(value.initialValues.originY) + Number(value.initialValues.height),
  ).toBe(456);
  expect(
    Number(value.animations.originY) + Number(value.animations.height),
  ).toBe(456);
});
