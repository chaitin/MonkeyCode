/** Settings home and diagnostics share the selected device's actual ACP phase. */
import { useEffect, useState } from 'react';
import { accountIdentity } from '../api/settings';
import { acquireRuntime, ensureConnected, releaseRuntime } from './sessions';

export function useRuntimeConnectionStatus(machineId: string | null): string {
  const account = accountIdentity();
  const key = `${account}:${machineId ?? ''}`;
  const [state, setState] = useState({ key, status: '未连接' });
  useEffect(() => {
    if (!machineId) return;
    let live = true;
    const runtime = acquireRuntime(machineId);
    const refresh = () => {
      if (!live) return;
      const status = {
        ready: '已连接',
        idle: '未连接',
        connecting: '连接中',
        reconnecting: '重新连接中',
        failed: '连接失败',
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
  return state.key === key ? state.status : '未连接';
}
