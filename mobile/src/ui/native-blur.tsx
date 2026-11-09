/**
 * [INPUT]: 依赖 react-native 的 Platform / UIManager / requireNativeComponent 与
 *          @react-native-community/blur 的 BlurView（鸿蒙由 rnoh_blur 提供同名组件）。
 * [OUTPUT]: 当前平台可用的背景模糊组件；不可用时返回 null。
 * [POS]: 页头之外的「真实背景模糊」入口；dock 与多选编辑条共用。
 * [PROTOCOL]:
 *   1. 三端实现不同，但对外是同一组 props：
 *      - Android：本仓的 MonkeyHeaderBlur（eightbitlab BlurView），`fade=false` 关掉渐隐；
 *      - iOS：community/blur 的 UIVisualEffectView 封装；
 *      - 鸿蒙：headerblur 目录里改造过的 BlurView（NODE_BACKGROUND_BLUR_STYLE）。
 *   2. 不能用 community 的 AndroidBlurView：本仓安卓侧只验证过 MonkeyHeaderBlur，
 *      页头的 MaskedView 会裁掉 RenderEffect 那条结论也是绕开它才成立的。
 *   3. 用 require 懒加载：模块缺失时是「没有模糊」，不该让整棵组件树在 import 期抛错。
 */

import React from 'react';
import {
  Platform,
  UIManager,
  type ViewProps,
} from 'react-native';
import { AndroidBackgroundBlur } from './android-background-blur';

export interface BlurProps {
  style?: ViewProps['style'];
  blurType?: 'light' | 'dark';
  blurAmount?: number;
  blurRadius?: number;
  overlayColor?: string;
}

/** 原生模糊组件；不可用返回 null。 */
export type NativeBlurComponent = React.ComponentType<BlurProps>;

let cached: NativeBlurComponent | null | undefined;

function resolve(): NativeBlurComponent | null {
  const has = (name: string): boolean => {
    try {
      return UIManager.hasViewManagerConfig(name);
    } catch {
      return false;
    }
  };

  if (Platform.OS === 'android') {
    if (!has('MonkeyHeaderBlur') || !AndroidBackgroundBlur) return null;
    const Host = AndroidBackgroundBlur;
    // fade 只在页头用；dock 要整块均匀模糊
    return props => <Host style={props.style} fade={false} />;
  }

  if (!has('BlurView')) return null;
  const { BlurView } = require('@react-native-community/blur') as {
    BlurView: NativeBlurComponent;
  };
  return props => <BlurView {...props} />;
}

export function nativeBlur(): NativeBlurComponent | null {
  if (cached === undefined) {
    try {
      cached = resolve();
    } catch {
      cached = null;
    }
  }
  return cached;
}

/** 测试用：清掉缓存，让下一条用例重新探测（例如模拟模块缺失）。 */
export function resetNativeBlurForTests(): void {
  cached = undefined;
}
