/** Conversation permission switch; legacy chip and mode-list sheet variants were removed. */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import type { SessionModes } from '../types';
import type { Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';
export interface ModePickerProps {
  modes: SessionModes | null;
  onSelect(modeId: string): void;
}
export function isDangerousMode(id: string): boolean {
  return id === 'bypassPermissions';
}
export function ModePicker({
  modes,
  onSelect,
}: ModePickerProps): React.JSX.Element | null {
  const styles = useStyles(makeStyles);
  if (!modes || !modes.availableModes.length) return null;
  const dangerous = isDangerousMode(modes.currentModeId);
  const safeMode =
    modes.availableModes.find(mode => mode.id === 'auto') ??
    modes.availableModes.find(mode => !isDangerousMode(mode.id));
  // 服务端根本没有免审批档时这个开关无事可做，整块不渲染
  if (!safeMode) return null;

  return (
    <HapticPressable
      accessibilityRole="switch"
      accessibilityLabel="完全信任"
      accessibilityHint={
        dangerous
          ? '当前所有操作直接执行，点按改回自动审批'
          : '点按后所有操作直接执行，不再询问'
      }
      accessibilityState={{ checked: dangerous }}
      testID="mode-picker-trigger"
      onPress={() => onSelect(dangerous ? safeMode.id : 'bypassPermissions')}
      hitSlop={6}
      style={({ pressed }) => [
        styles.toggle,
        dangerous && styles.toggleDanger,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.toggleText, dangerous && styles.toggleTextDanger]}>
        {dangerous ? '完全信任' : '自动审批'}
      </Text>
    </HapticPressable>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    toggle: {
      alignItems: 'center',
      justifyContent: 'center',
      height: 30,
      paddingHorizontal: theme.space.sm,
      borderRadius: theme.radius.xl / 2,
    },
    toggleDanger: { backgroundColor: theme.color.dangerBg },
    toggleText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    toggleTextDanger: { color: theme.color.danger },
    pressed: { opacity: 0.75 },
  });
