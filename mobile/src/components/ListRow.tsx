/**
 * [INPUT]: 依赖 src/ui/theme 的颜色与尺寸 token。
 * [OUTPUT]: 提供带分隔线的统一列表行，供设备、会话、设置复用。
 * [POS]: 列表视觉的唯一实现；页面不自己画分隔线与按压底色。
 * [PROTOCOL]: 规格见 docs/IMPLEMENTATION-PLAN.md 第 13.3 节（不用卡片，1px 浅分隔线）。
 */

import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { ReactNode } from 'react';

import { type Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';

export interface ListRowProps {
  title: string;
  subtitle?: string;
  /** 右侧区域：状态点、箭头、数值等 */
  right?: ReactNode;
  /** 左侧区域：状态点等。不传则标题从行首开始 */
  left?: ReactNode;
  disabled?: boolean;
  onPress?: () => void;
  /** 最后一行不画分隔线，避免列表底部多出一条 */
  last?: boolean;
  testID?: string;
}

/**
 * 整行可点、按下铺底。禁用时文字变浅且不响应点击。
 * `left` 与 `right` 由调用方决定内容，本组件只管排版。
 */
export function ListRow({
  title,
  subtitle,
  right,
  left,
  disabled = false,
  onPress,
  last = false,
  testID,
}: ListRowProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const [pressed, setPressed] = useState(false);
  const interactive = !disabled && typeof onPress === 'function';

  const handlePressIn = useCallback(() => setPressed(true), []);
  const handlePressOut = useCallback(() => setPressed(false), []);

  return (
    <HapticPressable
      testID={testID}
      accessibilityRole={interactive ? 'button' : 'text'}
      accessibilityState={{ disabled: !interactive }}
      disabled={!interactive}
      onPress={interactive ? onPress : undefined}
      onPressIn={interactive ? handlePressIn : undefined}
      onPressOut={interactive ? handlePressOut : undefined}
      style={[
        styles.row,
        !last && styles.divider,
        interactive && pressed && styles.pressed,
      ]}>
      {left ? <View style={styles.left}>{left}</View> : null}
      <View style={styles.body}>
        <Text
          numberOfLines={1}
          style={[styles.title, disabled && styles.titleDisabled]}>
          {title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={1}
            style={[styles.subtitle, disabled && styles.subtitleDisabled]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
    </HapticPressable>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: theme.space.md - theme.space.xs,
    paddingHorizontal: theme.space.md,
    backgroundColor: theme.color.bg,
  },
  divider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.border,
  },
  pressed: { backgroundColor: theme.color.bgPressed },
  left: {
    marginRight: theme.space.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1 },
  title: {
    fontSize: theme.font.body,
    lineHeight: theme.lineHeight.body,
    color: theme.color.text,
  },
  titleDisabled: { color: theme.color.textMuted },
  subtitle: {
    marginTop: 2,
    fontSize: theme.font.caption,
    color: theme.color.textMuted,
  },
  subtitleDisabled: { color: theme.color.textMuted },
  right: { marginLeft: theme.space.sm, alignItems: 'flex-end' },
});

export default ListRow;
