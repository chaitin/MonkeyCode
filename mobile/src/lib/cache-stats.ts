/**
 * [INPUT]: 依赖原生 FileTransfer 的 cacheUsage / clearCache 两个方法。
 * [OUTPUT]: 按分类读取本地缓存占用，并提供逐类或全量清理。
 * [POS]: 「设置 → 本地缓存」的文件侧数据源；与会话正文归档（AsyncStorage）
 *        分开统计，两类语义不同，混在一起用户看不懂。
 * [PROTOCOL]:
 *   1. 分类由原生侧定义，这里的 CacheCategory 只是镜像。新增目录时三端都要改，
 *      且必须同时在 native 侧登记，否则该类永远不会出现在界面上。
 *   2. 统计失败不抛给界面：拿不到的类目按 0 计，partial 标记让界面显示「≥」。
 *      一个目录读不到不该让整页空白。
 *   3. 清理后调用方负责重新统计（clear 只删文件，不返回新的大小）。
 */

import { Platform } from 'react-native';

import type { CacheCategory, CacheUsage } from '../native/file-transfer';

export type { CacheCategory, CacheUsage };

/** 类目 → 文案键。顺序即界面展示顺序。 */
export const CACHE_CATEGORIES: readonly CacheCategory[] = [
  'images',
  'opened',
  'logs',
  'crashes',
  'updates',
  'avatars',
] as const;

/**
 * 读一次分类占用。
 *
 * 原生不可用（如桌面端调试宿主）时返回空列表而不是抛错：缓存页在那种环境下
 * 仍然要能打开，只是不显示文件缓存这一节。
 */
export async function readCacheUsage(): Promise<CacheUsage> {
  const module = safeModule();
  if (!module) return { categories: [], total: 0, partial: false };
  try {
    return await module.cacheUsage();
  } catch {
    return { categories: [], total: 0, partial: true };
  }
}

/** 清空指定类目；不传则清全部。返回是否成功。 */
export async function clearCache(categories?: CacheCategory[]): Promise<boolean> {
  const module = safeModule();
  if (!module) return false;
  try {
    await module.clearCache(categories ?? []);
    return true;
  } catch {
    return false;
  }
}

/**
 * 取原生模块，但没有就返回 null 而不是抛错。
 *
 * 与 file-transfer 的 required() 不同：那边缺模块意味着上传功能不可用，
 * 必须明确报错；缓存统计只是辅助信息，缺了静默降级更合适。
 */
function safeModule(): {
  cacheUsage(): Promise<CacheUsage>;
  clearCache(categories: CacheCategory[]): Promise<void>;
} | null {
  const { NativeModules } = require('react-native') as typeof import('react-native');
  const module = NativeModules.MonkeyFileTransfer as
    | {
        cacheUsage?: () => Promise<CacheUsage>;
        clearCache?: (categories: CacheCategory[]) => Promise<void>;
      }
    | undefined;
  if (
    !module ||
    typeof module.cacheUsage !== 'function' ||
    typeof module.clearCache !== 'function'
  ) {
    return null;
  }
  return module as {
    cacheUsage(): Promise<CacheUsage>;
    clearCache(categories: CacheCategory[]): Promise<void>;
  };
}

/** 该平台是否支持文件缓存统计。 */
export function cacheStatsSupported(): boolean {
  const os = String(Platform.OS);
  return (os === 'android' || os === 'ios' || os === 'harmony') && safeModule() !== null;
}
