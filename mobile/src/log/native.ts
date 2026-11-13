/**
 * [INPUT]: 依赖各端注册的 NativeModules.MonkeyAppLogs。
 * [OUTPUT]: 提供实时追加、列出、分享、launch_id 与当前文件名的原生桥。
 * [POS]: src/log 的原生边界；上层不知道文件怎么落盘，只调这四个方法。
 * [PROTOCOL]: 鸿蒙与未注册平台返回 false / 空数组，调用方降级为纯 console。
 */

import { NativeModules, Platform } from 'react-native';

import type { AppLogFile } from './types';

interface AppLogsNative {
  /** 同步追加一行；返回是否写入成功。写入失败不能抛到业务链路。 */
  append(line: string): boolean;
  list(): Promise<AppLogFile[]>;
  /** 把指定文件打包成 ZIP，交给系统分享框。 */
  share(name: string): Promise<void>;
  currentFile(): string;
  /** 原生常量：本次进程的 launch id。 */
  launchId: string;
}

/**
 * 本次进程的 launch id；原生未注册时退化成 unknown，日志仍可写 console。
 *
 * 访问包在 try 里：部分单测会局部 mock react-native，此时 Platform / NativeModules
 * 可能为 undefined，日志模块不能因此让整个测试或业务崩溃。
 */
export const LAUNCH_ID: string = (() => {
  try {
    return (NativeModules?.MonkeyAppLogs as AppLogsNative | undefined)?.launchId ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();

function native(): AppLogsNative | undefined {
  try {
    const os = Platform?.OS;
    if (os !== 'android' && os !== 'ios') return undefined;
    return NativeModules?.MonkeyAppLogs as AppLogsNative | undefined;
  } catch {
    return undefined;
  }
}

export function appLogsSupported(): boolean {
  return Boolean(native());
}

export function appendLine(line: string): boolean {
  const module = native();
  if (!module) return false;
  try {
    return module.append(line);
  } catch {
    // 日志是旁路：写不进去也不能影响正在做的事
    return false;
  }
}

export async function listAppLogs(): Promise<AppLogFile[]> {
  const module = native();
  if (!module) return [];
  return module.list();
}

export async function shareAppLog(name: string): Promise<void> {
  const module = native();
  if (!module) throw new Error('当前平台不支持日志导出');
  await module.share(name);
}

export function currentLogFile(): string | undefined {
  const module = native();
  if (!module) return undefined;
  try {
    return module.currentFile();
  } catch {
    return undefined;
  }
}
