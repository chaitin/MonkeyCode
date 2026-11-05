/**
 * [INPUT]: Task-local ProcessDisclosure and shared native controls/theme.
 * [OUTPUT]: Group-level subscriptions and the centered collapse-all control.
 * [POS]: Chat-screen disclosure context; keeps expansion outside virtualized cells.
 * [PROTOCOL]: See docs/UI-COMPOSITION.md, conversation turns and execution cards.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
} from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ProcessDisclosure } from '../lib/process-disclosure';
import { HapticPressable } from './HapticPressable';
import { Icon } from './Icon';
import { useStyles, useTheme } from './ThemeProvider';
import type { Theme } from './theme';

export { ProcessDisclosure, processGroupId } from '../lib/process-disclosure';
const Context = createContext<ProcessDisclosure | null>(null);
export const ProcessDisclosureProvider = Context.Provider;
export const useProcessDisclosure = () => useContext(Context);
const subscribeNone = () => () => {};
const getFalse = () => false;
const getZero = () => 0;

export function useProcessGroup(id: string, initiallyOpen = false) {
  const store = useProcessDisclosure();
  const [local, setLocal] = useState(initiallyOpen);
  const snapshot = useCallback(() => store?.isOpen(id) ?? false, [id, store]);
  const controlled = useSyncExternalStore(
    store?.subscribe ?? subscribeNone,
    snapshot,
    snapshot,
  );
  const setOpen = useCallback(
    (value: boolean) => {
      if (store) store.toggle(id, value);
      else setLocal(value);
    },
    [id, store],
  );
  return {
    open: store ? controlled : local,
    setOpen,
    controlled: Boolean(store),
  };
}

export function useProcessBulkClosing() {
  const store = useProcessDisclosure();
  return useSyncExternalStore(
    store?.subscribe ?? subscribeNone,
    store?.bulkClosing ?? getFalse,
    store?.bulkClosing ?? getFalse,
  );
}

export function CollapseProcessesButton({ onPress }: { onPress(): void }) {
  const store = useProcessDisclosure();
  const count = useSyncExternalStore(
    store?.subscribe ?? subscribeNone,
    store?.openCount ?? getZero,
    store?.openCount ?? getZero,
  );
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  if (!count) return null;
  return (
    <View style={styles.wrap}>
      <HapticPressable
        testID="collapse-processes"
        accessibilityRole="button"
        accessibilityLabel="收起执行过程"
        onPress={onPress}
        style={styles.button}
      >
        <Icon name="chevron-up" size={14} color={theme.color.textSecondary} />
        <Text style={styles.text}>收起执行过程</Text>
      </HapticPressable>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    wrap: { alignItems: 'center', marginBottom: theme.space.sm },
    button: {
      minHeight: 36,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.xs,
      paddingHorizontal: theme.space.md,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.processCardBg,
      ...theme.elevation.floatingControl,
    },
    text: { ...theme.typography.caption, color: theme.color.textSecondary },
  });
