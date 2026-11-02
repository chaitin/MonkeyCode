/**
 * [INPUT]: 依赖 src/lib/contract 的 RemoteDeviceView 与 src/types 的 DeviceEntry。
 * [OUTPUT]: 由设备目录派生「该进哪一页」：无设备引导 / 离线任务页 / 正常任务页。
 * [POS]: App 路由判定的唯一依据；把「装了没开远程访问」「开了但都离线」这类
 *        业务判断从 App.tsx 里抽出来，单测能覆盖到。
 * [PROTOCOL]: 判定顺序见 docs/UI-REFACTOR-PLAN.md §P3；
 *             换设备时 `activeMachineId` 的记忆由调用方负责。
 */

import type { DeviceEntry } from '../types';

/**
 * 设备目录派生的入口状态。
 *
 * - `setup`     ：目录为空 → 引导用户装桌面端
 * - `enable`    ：有设备但都没开远程访问 → 引导用户去电脑上打开那个开关
 * - `offline`   ：有设备、开了远程访问，但当前都离线 → 进任务页离线可读
 * - `online`    ：至少一台可连 → 正常进任务页
 */
export type DeviceEntryState = 'setup' | 'enable' | 'offline' | 'online';

/**
 * 设备是否「已经装了 MonkeyAI」。
 *
 * 只看「服务端认得出这台机器、它有执行能力」。
 *
 * 两个条件都**不能**加进来，否则引导页会指错方向：
 * - `compatible`：设备关闭远程访问后不再对外声明协议版本（实测 `protocols`
 *   变成 `{}` → false）。算进来的话「装了但没开开关」会被判成「还没装」。
 * - `revoked`：电脑上关掉「允许其他设备远程访问」时，服务端的 `access_state`
 *   实测就是 `revoked`（不是 `disabled`）。算进来的话用户一关开关，
 *   整页就从任务页跳回「安装桌面端」——他明明装好了，只是关了个开关。
 *
 * 真正不可用的设备由服务端从目录里移除，那时 `devices` 为空，自然落到 setup。
 * `compatible` / `revoked` 只影响「能不能真的连上」，见 contract.isConnectable。
 */
function isInstalled(device: DeviceEntry): boolean {
  return device.executionSupported;
}

/**
 * 设备是否「开了远程访问」。
 *
 * 服务端对「关闭开关」与「撤销授权」回的都是 `revoked`，
 * 两者对用户的含义相同：去电脑上重新授权。这里只认 `enabled`。
 */
function hasRemoteAccess(device: DeviceEntry): boolean {
  return device.accessState === 'enabled';
}

/** 设备当前是否在线。 */
function isOnline(device: DeviceEntry): boolean {
  return device.status === 'online';
}

/**
 * 判定入口状态。
 *
 * 顺序有语义，不能调换：
 * 1. 一台设备都没有（或没有任何一台有执行能力）→ setup。
 *    这时说「去开远程访问」是无意义的。
 * 2. 有装好的设备、但没有任何一台开了远程访问 → enable。
 *    注意「关掉开关」在服务端也是 `revoked`，所以这里一并归到 enable。
 * 3. 有开了远程访问的、但在线的一台都没有 → offline（走离线可读）。
 * 4. 其余 → online。
 *
 * 注意第 3 步用的是「装了且开了」的设备集合：一台装了没开的设备
 * 不该让它算成 offline，那是 enable 的情况。
 */
export function deviceEntryState(devices: DeviceEntry[]): DeviceEntryState {
  if (devices.length === 0) return 'setup';

  const installed = devices.filter(isInstalled);
  if (installed.length === 0) return 'setup';

  const accessible = installed.filter(hasRemoteAccess);
  if (accessible.length === 0) return 'enable';

  return accessible.some(isOnline) ? 'online' : 'offline';
}

/**
 * 离线时该进哪台设备的任务页。
 *
 * 优先用上次选中的那台（还在目录里就用它），否则取最近在线过的一台：
 * 用户最可能想看的正是他上次用过的那台电脑上的任务。
 */
export function pickOfflineMachine(
  devices: DeviceEntry[],
  remembered?: string | null,
): string | null {
  const candidates = devices.filter(
    device => isInstalled(device) && hasRemoteAccess(device),
  );
  if (candidates.length === 0) return null;

  const rememberedHit = remembered
    ? candidates.find(device => device.machineId === remembered)
    : undefined;
  if (rememberedHit) return rememberedHit.machineId;

  const seen = (value: string | null): number => {
    if (!value) return 0;
    const at = Date.parse(value);
    return Number.isNaN(at) ? 0 : at;
  };

  return [...candidates]
    .sort((a, b) => seen(b.lastSeenAt) - seen(a.lastSeenAt))
    .map(device => device.machineId)[0];
}
