/** [INPUT]: 依赖启动帧采样的纯判定函数。 [OUTPUT]: 校验长帧比例阈值与样本不足保护。 [POS]: motion-auto 的回归测试。 */
jest.mock('../src/store/ui', () => ({
  uiSnapshot: () => ({ motionReduced: false, motionReducedUserSet: false }),
  setMotionReducedAuto: jest.fn(),
}));

import {
  JANK_FRAME_RATIO,
  LONG_FRAME_MS,
  MIN_SAMPLE_FRAMES,
  isJankyFrameDeltas,
} from '../src/lib/motion-auto';

describe('启动帧采样判定', () => {
  it('正常帧间隔不会触发精简动效', () => {
    const deltas = Array.from({ length: 40 }, () => 16.7);
    expect(isJankyFrameDeltas(deltas)).toBe(false);
  });

  it('长帧比例达到阈值时触发', () => {
    const deltas = Array.from({ length: MIN_SAMPLE_FRAMES }, (_, i) =>
      i < MIN_SAMPLE_FRAMES * JANK_FRAME_RATIO ? LONG_FRAME_MS + 1 : 16.7,
    );
    expect(isJankyFrameDeltas(deltas)).toBe(true);
  });

  it('长帧比例不到一半时不触发', () => {
    const belowThreshold = Math.ceil(MIN_SAMPLE_FRAMES * JANK_FRAME_RATIO) - 1;
    const deltas = Array.from({ length: MIN_SAMPLE_FRAMES }, (_, i) =>
      i < belowThreshold ? LONG_FRAME_MS + 1 : 16.7,
    );
    expect(isJankyFrameDeltas(deltas)).toBe(false);
  });

  it('样本不足时不判断，避免把后台空闲当成卡顿', () => {
    const deltas = Array.from({ length: MIN_SAMPLE_FRAMES - 1 }, () => 50);
    expect(isJankyFrameDeltas(deltas)).toBe(false);
  });
});
