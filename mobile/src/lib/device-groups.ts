/**
 * [INPUT]: 依赖 src/types 的 DeviceEntry 与 DeviceAvailability。
 * [OUTPUT]: 把设备按可用性切成四组（云电脑 / 在线 / 离线 / 未开启远程访问），并给出组标题与组内排序。
 * [POS]: 设备切换 sheet 的分组规则；页面只负责渲染，不做分类。
 * [PROTOCOL]: 组顺序固定为 云电脑 → 在线 → 离线 → 未开启远程访问；
 *             只有在线且标记为云电脑的设备进第一组，其余按 availability 归组。
 */

import type { DeviceAvailability, DeviceEntry } from '../types';
import { t } from '../i18n';

/** 分组类型，顺序即展示顺序。 */
export type DeviceGroupKind =
  | 'cloud'
  | 'available'
  | 'offline'
  | 'remote_disabled';

export interface DeviceGroup {
  kind: DeviceGroupKind;
  title: string;
  /** 右侧计数，例如「3 台」 */
  caption: string;
  devices: DeviceEntry[];
}

/** 分组标题。用「在线 / 离线」而不是「可用 / 不可用」：说的是设备当下状态，不是能力评价。 */
/** 分组标题。用取值函数：常量表会在模块加载时固化文案。 */
export const DEVICE_GROUP_TITLE: Record<DeviceGroupKind, () => string> = {
  cloud: () => t('comp.cloudComputer'),
  available: () => t('comp.online'),
  offline: () => t('comp.offline'),
  remote_disabled: () => t('comp.remoteOff'),
};

/**
 * availability → 分组。
 *
 * 分组按「用户要做什么」切，而不是按「能不能连上」切：
 * - 未开启远程访问 / 已撤销 / 版本不兼容：远程访问这条路本身没通。
 *   前两个要人去电脑上改设置，最后一个要人去升级客户端——动作都在电脑那一侧。
 * - 离线：远程访问是好的，设备只是当下不在（关机、断网、休眠）。
 *
 * 真正的差异留在行的副标题里（已撤销 / 版本不兼容）。
 *
 * 写成完整的 Record 而不是 Object.fromEntries 之类的松散结构：
 * 不支持执行的设备不进入选择器，也不参与分组计数。
 * DeviceAvailability 新增值时这里会直接编译失败，不会静默落到某个兜底组。
 */
const GROUP_OF: Record<DeviceAvailability, DeviceGroupKind | null> = {
  available: 'available',
  offline: 'offline',
  revoked: 'remote_disabled',
  remote_disabled: 'remote_disabled',
  no_execution: null,
  incompatible: 'remote_disabled',
};

/** 组内排序：先按名字，再按 machineId 兜底，保证顺序稳定不随刷新跳动。 */
function byName(a: DeviceEntry, b: DeviceEntry): number {
  const nameA = a.displayName || a.machineId;
  const nameB = b.displayName || b.machineId;
  return (
    nameA.localeCompare(nameB, 'zh-Hans-CN') ||
    a.machineId.localeCompare(b.machineId)
  );
}

/**
 * 把设备分成四组。
 *
 * 空组不返回：一个「离线（0 台）」的分组只占位置、不提供信息。
 * 组内按名字排——设备列表会定时刷新，按到达顺序排会让同一条
 * 在列表里上下游走，用户刚记住的位置就变了。
 *
 * 云电脑只在「在线」时单独成组：停机或离线的云电脑和普通离线设备
 * 要做的事一样（去看一眼状态），没必要占一个总是空着的组标题。
 */
export function groupDevices(devices: DeviceEntry[]): DeviceGroup[] {
  const buckets: Record<DeviceGroupKind, DeviceEntry[]> = {
    cloud: [],
    available: [],
    offline: [],
    remote_disabled: [],
  };

  for (const device of devices) {
    const kind = GROUP_OF[device.availability];
    if (kind === null || device.executionSupported === false) continue;
    buckets[device.cloud && kind === 'available' ? 'cloud' : kind].push(device);
  }

  const order: DeviceGroupKind[] = [
    'cloud',
    'available',
    'offline',
    'remote_disabled',
  ];
  const groups: DeviceGroup[] = [];
  for (const kind of order) {
    const list = buckets[kind];
    if (list.length === 0) continue;
    groups.push({
      kind,
      title: DEVICE_GROUP_TITLE[kind](),
      caption: t('c7.deviceCount', { count: list.length }),
      devices: [...list].sort(byName),
    });
  }
  return groups;
}
