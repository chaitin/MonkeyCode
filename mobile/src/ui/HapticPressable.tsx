/**
 * [INPUT]: 依赖 react-native 的 Pressable 与 src/lib/haptics 的 haptic。
 * [OUTPUT]: 带触觉反馈的 Pressable：点击震 light，长按震 medium，可逐处覆盖。
 * [POS]: 全应用按钮/列表行的统一按压组件；界面不再各自调用 haptic。
 * [PROTOCOL]:
 *   1. 只在**真正触发动作**时震（onPress / onLongPress），不在 onPressIn 震：
 *      列表里按下就震的话，滑动滚动会一路误触。
 *   2. 已有语义更强的反馈（成功、失败、危险确认）时，把 feedback 传成对应档位，
 *      或传 'none' 交给调用方自己震，避免同一次点击震两下。
 *   3. disabled 时 RN 不会调用 onPress，这里不必额外判断。
 */

import React from 'react';
import { Pressable, type PressableProps } from 'react-native';

import { haptic, type HapticKind } from '../lib/haptics';

export interface HapticPressableProps extends PressableProps {
  /**
   * 点击时的震感；默认 light（选中、切页这一档）。
   * 传 'none' 表示不在这里震——调用方会在动作真正完成后自己给结果反馈。
   */
  feedback?: HapticKind | 'none';
  /** 长按的震感；默认 medium，与长按进入多选的手感一致 */
  longPressFeedback?: HapticKind | 'none';
}

export function HapticPressable({
  feedback = 'light',
  longPressFeedback = 'medium',
  onPress,
  onLongPress,
  ...rest
}: HapticPressableProps): React.JSX.Element {
  return (
    <Pressable
      {...rest}
      onPress={
        onPress
          ? event => {
              if (feedback !== 'none') haptic(feedback);
              onPress(event);
            }
          : undefined
      }
      onLongPress={
        onLongPress
          ? event => {
              if (longPressFeedback !== 'none') haptic(longPressFeedback);
              onLongPress(event);
            }
          : undefined
      }
    />
  );
}

export default HapticPressable;
