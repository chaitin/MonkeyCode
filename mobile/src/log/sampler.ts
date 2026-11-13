/**
 * [INPUT]: 事件名、级别、launch_id 与本进程序号。
 * [OUTPUT]: 决定这条 info 是否保留。
 * [POS]: 采样策略的唯一实现；调用点不应自己掷骰子。
 * [PROTOCOL]: 只采样低价值 info；warn/error 与关键链路永不采样，见文档第 5 节。
 */

import type { LogLevel } from './types';

/** 采样率：仅对下面这些事件生效。 */
export const INFO_SAMPLE_RATE = 0.2;

/** 低价值 info：量大、单独看没有排障价值，聚合后才有意义。 */
const SAMPLED_EVENTS = new Set([
  'boot.stage',
  'task.state.refresh',
  'task.queue.refresh',
  'task.activity.read',
  'device.list.result',
]);

/* eslint-disable no-bitwise -- FNV-1a 的异或与无符号右移是算法本身，不是风格问题 */
function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
/* eslint-enable no-bitwise */

/**
 * 确定性采样。
 *
 * 用 launch_id + 序号 + 事件名做哈希，而不是 Math.random()：
 * 同一条日志在同一个进程里只会被判一次，重放与单测都可复现。
 */
export function shouldKeep(
  event: string,
  level: LogLevel,
  launchId: string,
  sequence: number,
): boolean {
  if (level !== 'info') return true;
  if (!SAMPLED_EVENTS.has(event)) return true;
  const bucket = fnv1a(`${launchId}:${sequence}:${event}`) % 100;
  return bucket < INFO_SAMPLE_RATE * 100;
}
