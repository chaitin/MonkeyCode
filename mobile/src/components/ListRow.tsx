/**
 * [INPUT]: 依赖 src/ui/theme 的颜色与尺寸 token。
 * [OUTPUT]: 提供无分隔线的 HeroUI 组合列表行，供设备、会话、设置复用。
 * [POS]: 列表视觉的唯一实现；页面不自己画分隔线与按压底色。
 * [PROTOCOL]: 文字使用 ItemTitle / ItemDescription，视觉不添加分隔线。
 */

import React, { useCallback, useState } from 'react';
import { StyleSheet } from 'react-native';
import { SettingsListGroup } from '../ui/settings/controls';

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
  /** 保留旧调用接口；当前列表统一不绘制分隔线。 */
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
    <SettingsListGroup.Item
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
      ]}
    >
      {left ? (
        <SettingsListGroup.ItemPrefix style={styles.left}>
          {left}
        </SettingsListGroup.ItemPrefix>
      ) : null}
      <SettingsListGroup.ItemContent style={styles.body}>
        <SettingsListGroup.ItemTitle
          numberOfLines={1}
          style={[styles.title, disabled && styles.titleDisabled]}
        >
          {title}
        </SettingsListGroup.ItemTitle>
        {subtitle ? (
          <SettingsListGroup.ItemDescription
            style={[styles.subtitle, disabled && styles.subtitleDisabled]}
          >
            {subtitle}
          </SettingsListGroup.ItemDescription>
        ) : null}
      </SettingsListGroup.ItemContent>
      {right ? (
        <SettingsListGroup.ItemSuffix style={styles.right}>
          {right}
        </SettingsListGroup.ItemSuffix>
      ) : null}
    </SettingsListGroup.Item>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      paddingVertical: theme.space.sm,
      paddingHorizontal: theme.space.md,
      backgroundColor: theme.color.bg,
    },
    divider: {
      borderBottomWidth: 0,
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
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    titleDisabled: { color: theme.color.textMuted },
    subtitle: {
      marginTop: 2,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    subtitleDisabled: { color: theme.color.textMuted },
    right: { marginLeft: theme.space.sm, alignItems: 'flex-end' },
  });

export default ListRow;
