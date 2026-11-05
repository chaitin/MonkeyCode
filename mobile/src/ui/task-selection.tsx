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

/** Mounted only in the message viewport; header and composer stay visible. */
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
      style={[styles.loading, { backgroundColor: theme.color.bg }, style]}
    >
      <ActivityIndicator
        color={theme.color.textMuted}
        accessibilityLabel="正在加载任务"
      />
      <Text
        style={[theme.typography.caption, { color: theme.color.textMuted }]}
      >
        加载中…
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
