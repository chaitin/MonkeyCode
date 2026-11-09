/**
 * [INPUT]: 依赖 React Native 的 Vibration 与可选的 Android 原生模块 MonkeyHaptics。
 * [OUTPUT]: 统一的触觉反馈入口 `haptic(kind)`：light / medium / heavy / success / warning / error。
 * [POS]: 全应用唯一震动出口；界面不直接调 Vibration，也不自己判平台。
 * [PROTOCOL]:
 *   1. iOS 禁用触觉反馈，并隐藏设置开关；Android 走 HapticFeedbackConstants，
 *      Android 与鸿蒙没有对应模块时退回 `Vibration`，
 *      模块缺失、权限不足、调用抛错一律**静默跳过**，绝不让一次震动弄坏功能。
 *   2. 语义分三档力度 + 三种结果，界面只挑语义，不写时长：
 *      轻（选中、切页）/ 中（长按、发送）/ 重（危险操作的确认）。
 *   3. 开关由 `setHapticsEnabled` 控制，跟随设置页的「震动反馈」；
 *      关闭后这里直接返回，调用点不必各自判断。
 */

import { NativeModules, Platform, Vibration } from 'react-native';

export type HapticKind =
  | 'light'
  | 'medium'
  | 'heavy'
  | 'success'
  | 'warning'
  | 'error';

/**
 * 兜底震动时长（毫秒）。
 *
 * 数组表示「停/动/停/动」的节奏：成功是短促一下，警告与错误是两下。
 * 数值来自系统触觉反馈的手感对照，过长会显得像来电震动。
 * 导出给测试断言用：调用点不该自己写时长。
 */
export const FALLBACK_MS: Record<HapticKind, number | number[]> = {
  light: 10,
  medium: 22,
  heavy: 38,
  success: 16,
  warning: [0, 16, 60, 16],
  error: [0, 26, 50, 26],
};

/** Android 原生模块的最小形状；鸿蒙/iOS 没有时返回 null。 */
interface NativeHaptics {
  impact(kind: string): void;
}

let enabled = true;

/** iOS 禁用应用触觉反馈；web 没有震动支持。设置页也使用这份平台规则。 */
export function supportsHaptics(): boolean {
  return Platform.OS !== 'ios' && Platform.OS !== 'web';
}

/** 设置页的开关写到这里；关闭后所有调用变成空操作。 */
export function setHapticsEnabled(value: boolean): void {
  enabled = value;
}

export function hapticsEnabled(): boolean {
  return supportsHaptics() && enabled;
}

function nativeBackend(): NativeHaptics | null {
  const modules = NativeModules as Record<string, unknown>;
  const module = modules.MonkeyHaptics as NativeHaptics | undefined;
  return module && typeof module.impact === 'function' ? module : null;
}

/**
 * 触发一次触觉反馈。
 *
 * 调用点是「用户刚做完一个动作」的那一行，不要放进渲染函数或定时器里：
 * 渲染函数每次重绘都震一下，用户会以为手机出问题。
 */
export function haptic(kind: HapticKind): void {
  if (!hapticsEnabled()) return;
  try {
    const native = nativeBackend();
    if (native) {
      native.impact(kind);
      return;
    }
    Vibration.vibrate(FALLBACK_MS[kind]);
  } catch {
    // 震动失败不影响任何功能：这里刻意不冒泡，也不打日志
  }
}

/** 测试与调试用：恢复默认开启。 */
export function resetHapticsForTests(): void {
  enabled = true;
}
