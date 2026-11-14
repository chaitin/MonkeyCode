/**
 * [INPUT]: 依赖 React Native 的帧回调与 UI 偏好状态。
 * [OUTPUT]: 启动后采样首屏帧间隔；卡顿时自动开启精简动效，用户手动改过则不动。
 * [POS]: 安卓启动性能探测；不阻塞首屏，不引入原生依赖。
 * [PROTOCOL]: 只有 motionReducedUserSet=false 时才允许写自动值；采样窗口约 1.2s。
 */

import { Platform } from 'react-native';

import { setMotionReducedAuto, uiSnapshot } from '../store/ui';
import { createLogger } from './log';

const log = createLogger('motion-auto');

/** 等首屏先画出第一帧，再开始采样。 */
export const SAMPLE_DELAY_MS = 800;
/** 采样窗口；太短会被启动噪声主导，太长会拖慢用户感知。 */
export const SAMPLE_WINDOW_MS = 1_200;
/** 超过两帧（60Hz）的间隔记为一次长帧。 */
export const LONG_FRAME_MS = 34;
/** 样本太少时不做判断，避免误把后台或空闲状态当成卡顿。 */
export const MIN_SAMPLE_FRAMES = 20;
/** 长帧占比达到这个值才认为“比较卡”。 */
export const JANK_FRAME_RATIO = 0.2;

/** 纯函数，便于单测：长帧比例是否超过阈值。 */
export function isJankyFrameDeltas(deltas: readonly number[]): boolean {
  if (deltas.length < MIN_SAMPLE_FRAMES) return false;
  let long = 0;
  for (const delta of deltas) {
    if (delta > LONG_FRAME_MS) long += 1;
  }
  return long / deltas.length >= JANK_FRAME_RATIO;
}

/**
 * 在首屏稳定后采样一次实际帧间隔。
 *
 * 只测“这段时间有没有持续掉帧”，不是跑分：高刷屏上的正常 8ms/16ms
 * 间隔不会被误判，只有超过 34ms 的长帧足够多时才开启精简动效。
 */
export function autoReduceMotion(): () => void {
  if (Platform.OS !== 'android') return () => {};
  const initial = uiSnapshot();
  if (initial.motionReduced || initial.motionReducedUserSet) return () => {};

  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let frame: number | null = null;

  const sample = () => {
    if (cancelled) return;
    const deltas: number[] = [];
    let last: number | null = null;
    const startedAt = Date.now();

    const tick = (now: number) => {
      if (cancelled) return;
      if (last !== null) deltas.push(now - last);
      last = now;
      if (Date.now() - startedAt < SAMPLE_WINDOW_MS) {
        frame = requestAnimationFrame(tick);
        return;
      }
      frame = null;
      const janky = isJankyFrameDeltas(deltas);
      const long = deltas.filter(delta => delta > LONG_FRAME_MS).length;
      log.info('首屏帧采样', {
        frames: deltas.length,
        long,
        janky,
      });
      if (janky) setMotionReducedAuto(true);
    };

    frame = requestAnimationFrame(tick);
  };

  timer = setTimeout(sample, SAMPLE_DELAY_MS);
  return () => {
    cancelled = true;
    if (timer !== null) clearTimeout(timer);
    if (frame !== null) cancelAnimationFrame(frame);
  };
}
