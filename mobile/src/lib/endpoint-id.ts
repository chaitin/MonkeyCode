/**
 * [INPUT]: 依赖 AsyncStorage 与 src/lib/id 的 uuid v4。
 * [OUTPUT]: 提供安装级、跨启动稳定的 machine_id（UUID）。
 * [POS]: 设备上报的身份来源；与桌面端的 machine_id 完全独立。
 * [PROTOCOL]: 服务端把 machine_id 当设备主键，每次安装只生成一次；
 *             复用桌面端的 UUID 会让会话上报 403（执行端与上报端不是同一台机器）。
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { uuidV4 } from './id';
import { createLogger, describeError } from './log';
import type { KeyValueStore } from './secure-store';

const log = createLogger('endpoint-id');

export const MACHINE_ID_KEY = 'monkeyai.endpoint.machineId';

/** 规范小写 UUID（8-4-4-4-12）。 */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 存储里已有的值能不能直接用。 */
export function isMachineId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * 读本机 machine_id；没有或已损坏就生成一个并落盘。
 *
 * 落盘失败也返回本次生成的值：这一次运行仍能上报，只是下次启动会换一个
 * 新设备。相比直接抛错（上报全废），这个取舍更划算。
 */
export async function loadOrCreateMachineId(
  storage: KeyValueStore = AsyncStorage as KeyValueStore,
): Promise<string> {
  let stored: string | null = null;
  try {
    stored = await storage.getItem(MACHINE_ID_KEY);
  } catch (error) {
    log.warn('读取 machine_id 失败，重新生成', describeError(error));
  }

  if (isMachineId(stored)) return stored;

  if (stored) log.warn('machine_id 形状非法，重新生成');
  const machineId = uuidV4();
  try {
    await storage.setItem(MACHINE_ID_KEY, machineId);
  } catch (error) {
    log.warn('machine_id 落盘失败，本次运行仍会使用', describeError(error));
  }
  log.info('已生成 machine_id', { machineId });
  return machineId;
}
