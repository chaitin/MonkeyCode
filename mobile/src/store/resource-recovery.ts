/** Resource catalog warmup on startup, foreground recovery and device reconnection. */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { loadModelCatalog } from './models';
import { loadSettingsCatalog } from './resource-catalogs';

export function useResourceRecovery(
  account: string | null,
  machine: string | null,
  online: boolean,
): void {
  useEffect(() => {
    if (!account) return;
    const check = () => {
      loadModelCatalog().catch(() => undefined);
      if (machine && online)
        loadSettingsCatalog(machine, account).catch(() => undefined);
    };
    check();
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active' && previous !== 'active') check();
      previous = next;
    });
    return () => subscription.remove();
  }, [account, machine, online]);
}
