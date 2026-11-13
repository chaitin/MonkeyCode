/**
 * [INPUT]: 依赖 react-native 的 AppState/Platform 与 src/build、src/lib/client-info。
 * [OUTPUT]: 提供 launch_id、app_session_id、平台与版本等公共字段。
 * [POS]: 运行日志的上下文中枢；每条日志的公共字段只从这里取。
 * [PROTOCOL]: 字段清单见 docs/APP-LOGGING.md 第 2 节；app_session_id 每次回前台换新。
 */

import { AppState, Platform } from 'react-native';

import { APP_VERSION } from '../build';
import { describeMobileClient } from '../lib/client-info';
import { appendLine, resolveLaunchId } from './native';
import type { LogScalar } from './types';

export interface LogContext {
  launch_id: string;
  app_session_id: string;
  platform: string;
  os_version: string;
  app_version: string;
  build?: string;
  channel?: string;
  machine_id?: string;
  server?: string;
  task_id?: string;
  turn_id?: string;
  request_id?: string;
}

let appSessionId = 's-1';
let sessionCounter = 1;
let sequence = 0;
let machineId: string | undefined;
let server: string | undefined;
let device: { platform: string; os_version: string; channel?: string; build?: string } | null =
  null;

/** 本进程内自增，用于采样与日志序号。 */
export function nextSequence(): number {
  sequence += 1;
  return sequence;
}

function readDevice(): { platform: string; os_version: string; channel?: string; build?: string } {
  if (device) return device;
  try {
    const info = describeMobileClient();
    device = info
      ? {
          platform: info.platform,
          os_version: info.os_version,
          channel: info.channel,
        }
      : { platform: String(Platform.OS), os_version: String(Platform.Version) };
  } catch {
    // 设备信息不是日志的前置条件，取不到就用平台常量兜底
    device = { platform: String(Platform.OS), os_version: String(Platform.Version) };
  }
  return device;
}

/** 设置/清除与安全相关的上下文；只存前 8 位与 host。 */
export function setLogScopeContext(next: { machineId?: string; server?: string }): void {
  if (next.machineId !== undefined) machineId = next.machineId;
  if (next.server !== undefined) server = next.server;
}

/** 当前公共字段快照。每次调用都重新拼，避免持有过期会话。 */
export function logContext(): LogContext {
  const info = readDevice();
  return {
    // 每次都问一次原生：鸿蒙的 TurboModule 可能在模块加载后稍晚才就绪
    launch_id: resolveLaunchId(),
    app_session_id: appSessionId,
    platform: info.platform,
    os_version: info.os_version,
    app_version: APP_VERSION,
    ...(info.build ? { build: info.build } : {}),
    ...(info.channel ? { channel: info.channel } : {}),
    ...(machineId ? { machine_id: machineId.slice(0, 8) } : {}),
    ...(server ? { server } : {}),
  };
}

/** 允许事件临时覆盖 task/turn/request 等字段。 */
export function withContext(fields: Record<string, LogScalar | undefined>): Record<string, LogScalar | undefined> {
  return { ...logContext(), ...fields };
}

/**
 * 前台驻留编号。
 *
 * 切后台再回前台换新，用来把「一次使用」内的事件串起来；
 * 换新时补一条 app.foreground（由 index.ts 发出，避免这里反向依赖事件名）。
 */
export function renewAppSession(): string {
  sessionCounter += 1;
  appSessionId = `s-${sessionCounter}`;
  return appSessionId;
}

export function currentAppSession(): string {
  return appSessionId;
}

/** 让 app_session_id 在切前台时更新；返回取消函数。 */
export function trackAppSession(onForeground: () => void, onBackground: () => void): () => void {
  let previous = AppState.currentState;
  const subscription = AppState.addEventListener('change', next => {
    if (next === previous) return;
    if (next === 'active') {
      renewAppSession();
      onForeground();
    } else if (previous === 'active') {
      onBackground();
    }
    previous = next;
  });
  return () => subscription.remove();
}

/** 记录最近一次写入的序号，供采样使用（测试可读）。 */
export function currentSequence(): number {
  return sequence;
}

/** 测试用：重置上下文。 */
export function resetLogContextForTests(): void {
  appSessionId = 's-1';
  sessionCounter = 1;
  sequence = 0;
  machineId = undefined;
  server = undefined;
  device = null;
}

/** 直接把一行已经序列化好的内容写给原生；供 sink 调用。 */
export function writeRaw(line: string): boolean {
  return appendLine(line);
}
