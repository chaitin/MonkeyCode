/** Task-switch loading is shared across the navigation and native page React roots. */
import React, { useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useTheme } from './ThemeProvider';
import { t } from '../i18n';

type Selection = { ready(): void };
let pending: Selection | null = null;
const listeners = new Set<() => void>();
const snapshot = () => pending;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function showTaskSelectionLoading(ready: () => void) {
  pending = { ready };
  listeners.forEach(listener => listener());
}
export function hideTaskSelectionLoading() {
  if (!pending) return;
  pending = null;
  listeners.forEach(listener => listener());
}

/** Defer expensive Markdown/native text layout until the drawer has closed. */
export function useTaskSelectionPending(): boolean {
  return useSyncExternalStore(subscribe, () => pending !== null);
}

/** Mounted over the message viewport without covering its wallpaper. */
export function TaskSelectionLoading({
  style,
}: {
  style?: StyleProp<ViewStyle>;
}) {
  const selection = useSyncExternalStore(subscribe, snapshot);
  const theme = useTheme();
  if (!selection) return null;
  return (
    <View
      testID="conversation-task-loading"
      pointerEvents="none"
      onLayout={() => {
        if (pending === selection) selection.ready();
      }}
      style={[styles.loading, style]}
    >
      <ActivityIndicator
        color={theme.color.textMuted}
        accessibilityLabel={t('c7.loadingTasks')}
      />
      <Text
        style={[theme.typography.caption, { color: theme.color.textMuted }]}
      >
        {t('vx.loadingDots')}
      </Text>
    </View>
  );
}
const styles = StyleSheet.create({
  loading: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
});
