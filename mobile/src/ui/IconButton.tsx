/**
 * [INPUT]: 依赖 ui/Icon 与主题 token。
 * [OUTPUT]: 统一的可点图标按钮：44 可点区域、36 按下底色、禁用变浅。
 * [POS]: 头部工具条与列表行的唯一图标按钮实现。
 * [PROTOCOL]: 不要用 Text 拼字符图标；新增图标先加在 ui/Icon.tsx。
 */

import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { HapticPressable } from './HapticPressable';

import { Icon, type IconName } from './Icon';
import { type Theme } from './theme';
import { useStyles, useTheme } from './ThemeProvider';

export interface IconButtonProps {
  name: IconName;
  /** 无障碍标签，必填：图标按钮没有文字，读屏只能靠它 */
  label: string;
  onPress?(): void;
  disabled?: boolean;
  /** 图标边长，默认 20 */
  size?: number;
  /** 图标颜色，默认正文色 */
  color?: string;
  testID?: string;
}

export function IconButton({
  name,
  label,
  onPress,
  disabled = false,
  size = 20,
  color,
  testID,
}: IconButtonProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [pressed, setPressed] = useState(false);
  const interactive = !disabled && typeof onPress === 'function';

  const onPressIn = useCallback(() => setPressed(true), []);
  const onPressOut = useCallback(() => setPressed(false), []);

  return (
    <HapticPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !interactive }}
      disabled={!interactive}
      onPress={onPress}
      onPressIn={interactive ? onPressIn : undefined}
      onPressOut={interactive ? onPressOut : undefined}
      hitSlop={4}
      style={styles.outer}>
      <View
        style={[
          styles.inner,
          interactive && pressed && styles.pressed,
          !interactive && styles.disabled,
        ]}>
        <Icon name={name} size={size} color={color ?? theme.color.text} />
      </View>
    </HapticPressable>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  outer: {
    width: theme.circle,
    height: theme.circle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inner: {
    width: 36,
    height: 36,
    borderRadius: theme.radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: theme.color.bgPressed },
  disabled: { opacity: 0.35 },
});

export default IconButton;
