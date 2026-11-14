/** Shared centered control for history pagination and collapsing execution processes. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ActivityGlyph } from '../components/ActivityGlyph';
import { HapticPressable } from './HapticPressable';
import { Icon, type IconName } from './Icon';
import { useStyles, useTheme } from './ThemeProvider';
import type { Theme } from './theme';

export function TranscriptPill({
  label,
  icon,
  testID,
  disabled = false,
  loading = false,
  iconOnly = false,
  maxWidth,
  onPress,
}: {
  label: string;
  icon: IconName;
  testID: string;
  disabled?: boolean;
  loading?: boolean;
  iconOnly?: boolean;
  /** 单行胶囊的最大宽度；长文案由 Text 尾部省略。 */
  maxWidth?: number;
  onPress(): void;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const constrained = maxWidth ? { maxWidth } : null;
  return (
    <View style={[styles.wrap, constrained]}>
      <HapticPressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: disabled || loading, busy: loading }}
        disabled={disabled || loading}
        onPress={onPress}
        style={[styles.button, iconOnly && styles.iconButton, constrained]}
      >
        {loading ? (
          <ActivityGlyph />
        ) : (
          <Icon name={icon} size={14} color={theme.color.textSecondary} />
        )}
        {!iconOnly ? (
          <Text numberOfLines={1} style={styles.text}>
            {label}
          </Text>
        ) : null}
      </HapticPressable>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    wrap: { alignItems: 'center', marginBottom: theme.space.sm },
    iconButton: { width: 36, paddingHorizontal: 0 },
    button: {
      minHeight: 36,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.xs,
      paddingHorizontal: theme.space.md,
      borderRadius: theme.radius.pill,
      /*
        浮在列表上的胶囊保持不透明：它不是对话内容的一部分，
        半透明会和背后滚过的正文叠在一起（T33 只改执行过程卡片与引用块）。
      */
      backgroundColor: theme.color.floatingControlBg,
      ...theme.elevation.floatingControl,
    },
    text: {
      flexShrink: 1,
      minWidth: 0,
      ...theme.typography.caption,
      color: theme.color.textSecondary,
    },
  });
