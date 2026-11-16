/**
 * [INPUT]: 依赖 Android/iOS 的 NativeModules.MonkeyAppLogs 与鸿蒙的 TurboModuleRegistry。
 * [OUTPUT]: 提供实时追加、列出、分享、launch_id 与当前文件名的原生桥。
 * [POS]: src/log 的原生边界；上层不知道文件怎么落盘，只调这几个方法。
 * [PROTOCOL]: 三端实现——Android AppLogsModule.kt、iOS MonkeyAppLogs.m、
 *             鸿蒙 harmony/entry/src/main/ets/applogs/。未注册平台返回 false / 空数组。
 *             鸿蒙没有 getConstants，launch id 是同步方法而不是常量，这里统一成一元访问。
 */

import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';

import type { AppLogFile } from './types';
import { t } from '../i18n';

interface AppLogsNative {
  /** 同步追加一行；返回是否写入成功。写入失败不能抛到业务链路。 */
  append(line: string): boolean;
  list(): Promise<AppLogFile[]>;
  /** 把指定文件打包成 ZIP，交给系统分享/保存。 */
  share(name: string): Promise<void>;
  currentFile(): string;
  /**
   * Android/iOS 是常量字符串；鸿蒙是同步方法。
   * 两种形态都接受，由 readLaunchId 归一。
   */
  launchId?: string | (() => string);
}

const LOGS_MODULE = 'MonkeyAppLogs';

/** Platform.OS 的类型里没有鸿蒙取值，按字符串判断。 */
function isHarmony(): boolean {
  const os = String(Platform?.OS ?? '');
  return os === 'harmony' || os === 'harmonyos' || os === 'ohos';
}

/**
 * 取原生模块。
 *
 * 鸿蒙只能走 TurboModuleRegistry：RNOH 不填 NativeModules。
 * 访问全部包在 try 里——部分单测会局部 mock react-native，
 * 此时 Platform / NativeModules 可能为 undefined，日志模块不能因此让业务崩溃。
 */
function native(): AppLogsNative | undefined {
  try {
    if (isHarmony()) {
      // TurboModule 类型没有业务方法声明，按形状断言；取不到时返回 null
      return (TurboModuleRegistry.get(LOGS_MODULE) ?? undefined) as unknown as
        | AppLogsNative
        | undefined;
    }
    const os = Platform?.OS;
    if (os !== 'android' && os !== 'ios') return undefined;
    return NativeModules?.[LOGS_MODULE] as AppLogsNative | undefined;
  } catch {
    return undefined;
  }
}

/** 归一 launch id：常量优先，其次是同步方法；都没有就退化成 unknown。 */
function readLaunchId(module: AppLogsNative | undefined): string {
  if (!module) return 'unknown';
  const value = module.launchId;
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'function') {
    try {
      const resolved = value.call(module);
      if (typeof resolved === 'string' && resolved) return resolved;
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

/**
 * 本次进程的 launch id。
 *
 * 在模块加载时取一次：JS 入口最先执行 install-logging，那时原生模块已注册。
 * 取不到时退化成 unknown，日志照常写 console，不影响启动。
 */
export const LAUNCH_ID: string = readLaunchId(native());

/** 鸿蒙的 launch id 在原生初始化前可能还是空串，需要时再补读一次。 */
export function resolveLaunchId(): string {
  if (LAUNCH_ID !== 'unknown') return LAUNCH_ID;
  return readLaunchId(native());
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
  if (!module) throw new Error(t('vx.logExportUnsupported'));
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
