/** Settings home and diagnostics share the selected device's actual ACP phase. */
import { useEffect, useState } from 'react';
import { accountIdentity } from '../api/settings';
import { acquireRuntime, ensureConnected, releaseRuntime } from './sessions';
import { t } from '../i18n';

export function useRuntimeConnectionStatus(machineId: string | null): string {
  const account = accountIdentity();
  const key = `${account}:${machineId ?? ''}`;
  const [state, setState] = useState({ key, status: t('runtime.notConnected') });
  useEffect(() => {
    if (!machineId) return;
    let live = true;
    const runtime = acquireRuntime(machineId);
    const refresh = () => {
      if (!live) return;
      // 每次取当前语言的文案：这份映射不能在模块加载时就固化。
      const status = {
        ready: t('runtime.connected'),
        idle: t('runtime.notConnected'),
        connecting: t('runtime.connecting'),
        reconnecting: t('runtime.reconnecting'),
        failed: t('runtime.failed'),
      }[runtime.client.phase()];
      setState(previous =>
        previous.key === key && previous.status === status
          ? previous
          : { key, status },
      );
    };
    ensureConnected(runtime).then(refresh).catch(refresh);
    const timer = setInterval(refresh, 1500);
    refresh();
    return () => {
      live = false;
      clearInterval(timer);
      releaseRuntime(machineId);
    };
  }, [key, machineId]);
  return state.key === key ? state.status : t('runtime.notConnected');
}
