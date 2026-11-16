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
import { ProcessDisclosure } from '../lib/process-disclosure';
import { TranscriptPill } from './TranscriptPill';
import { FadePresence } from './FadePresence';
import { t } from '../i18n';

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

export function CollapseProcessesButton({
  onPress,
  showScrollToBottom = false,
  onScrollToBottom,
}: {
  onPress(): void;
  showScrollToBottom?: boolean;
  onScrollToBottom?(): void;
}) {
  const store = useProcessDisclosure();
  const count = useSyncExternalStore(
    store?.subscribe ?? subscribeNone,
    store?.openCount ?? getZero,
    store?.openCount ?? getZero,
  );
  const visible = Boolean(count || (showScrollToBottom && onScrollToBottom));
  return (
    <FadePresence
      visible={visible}
      pointerEvents="box-none"
      style={styles.row}
    >
      {count ? (
        <TranscriptPill
          testID="collapse-processes"
          label={t('uiX.collapseProcess')}
          icon="chevron-up"
          onPress={onPress}
        />
      ) : null}
      {showScrollToBottom && onScrollToBottom ? (
        <TranscriptPill
          testID="scroll-to-bottom"
          label={t('uiX.backToBottom')}
          icon="chevron-down"
          iconOnly
          onPress={onScrollToBottom}
        />
      ) : null}
    </FadePresence>
  );
}

const styles = {
  row: {
    flexDirection: 'row' as const,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    gap: 8,
  },
};
