/** Shared reveal curve and device policy for the floating conversation. */
import { Platform } from 'react-native';

export function drawerUsesBlur(): boolean {
  return Platform.OS === 'ios' && Platform.constants.interfaceIdiom === 'phone';
}

/** Start gently at zero, then increase exponentially to one as the drawer opens. */
export function drawerEffectProgress(progress: number): number {
  'worklet';
  const p = Math.max(0, Math.min(1, progress));
  return (Math.exp(3 * p) - 1) / (Math.exp(3) - 1);
}

/**
 * 侧栏拉开多少之后对话页才开始变淡。
 *
 * 0.8：手指拉到八成以前对话页保持完全不透明，用户先看清侧栏本身；
 * 再往后才压暗。以前从第一帧就开始淡，刚划一点对话框就发灰，
 * 看起来像页面被误触关掉了（T17）。
 */
export const DRAWER_FADE_START = 0.8;

/**
 * 淡出用的进度：起点被抬到 DRAWER_FADE_START，终点仍是一。
 *
 * 阈值之后沿用同一条指数曲线，尾段仍然「越拉越快」，
 * 手感与原来的收尾一致，只是前半程不再提前变淡。
 * 不可减动效时由调用方直接置 0/1，不走这里。
 */
export function drawerFadeProgress(progress: number): number {
  'worklet';
  const p = Math.max(0, Math.min(1, progress));
  if (p <= DRAWER_FADE_START) return 0;
  return drawerEffectProgress((p - DRAWER_FADE_START) / (1 - DRAWER_FADE_START));
}

export interface DrawerSpringConfig {
  damping: number;
  stiffness: number;
  mass: number;
  overshootClamping: boolean;
}

/**
 * 展开 / 收起侧栏的弹簧参数。
 *
 * 安卓端的动画看起来比 iOS 慢一截（同样的参数，滚动与合成方式不同），
 * 所以单独给一档更硬的弹簧：刚度更高、惯量更低，落位更快。
 * 不改成 timing：弹簧才有拖到一半松手的自然收尾。
 */
export function drawerSpringConfig(os: string = Platform.OS): DrawerSpringConfig {
  if (os === 'android') {
    return { damping: 34, stiffness: 460, mass: 0.85, overshootClamping: true };
  }
  return { damping: 30, stiffness: 280, mass: 1, overshootClamping: true };
}
