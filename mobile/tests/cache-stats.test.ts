/**
 * [INPUT]: 依赖 src/lib/cache-stats 的分类读写与「本机缓存」页。
 * [OUTPUT]: 覆盖原生缺省时的降级、分类展示与单类/全量清理。
 * [POS]: 文件缓存统计的回归；与大类「本机缓存」（会话正文）分开验证。
 */

import { clearCache, readCacheUsage, cacheStatsSupported } from '../src/lib/cache-stats';

const { NativeModules } = require('react-native') as typeof import('react-native');

function installModule(impl: {
  cacheUsage?: () => Promise<unknown>;
  clearCache?: (categories: string[]) => Promise<void>;
}) {
  (NativeModules as Record<string, unknown>).MonkeyFileTransfer = impl;
}

afterEach(() => {
  delete (NativeModules as Record<string, unknown>).MonkeyFileTransfer;
});

describe('cache-stats', () => {
  it('原生没有这两个方法时降级：不支持、读回空、清理返回失败', async () => {
    installModule({});
    expect(cacheStatsSupported()).toBe(false);
    await expect(readCacheUsage()).resolves.toEqual({
      categories: [],
      total: 0,
      partial: false,
    });
    await expect(clearCache()).resolves.toBe(false);
  });

  it('原生齐全时透传分类结果', async () => {
    installModule({
      cacheUsage: async () => ({
        categories: [
          { category: 'images', bytes: 2048, files: 2 },
          { category: 'logs', bytes: 1024, files: 1 },
        ],
        total: 3072,
        partial: false,
      }),
      clearCache: async () => undefined,
    });
    expect(cacheStatsSupported()).toBe(true);
    await expect(readCacheUsage()).resolves.toMatchObject({ total: 3072 });
  });

  it('统计抛错时返回 partial，不让整页空掉', async () => {
    installModule({
      cacheUsage: async () => {
        throw new Error('boom');
      },
      clearCache: async () => undefined,
    });
    await expect(readCacheUsage()).resolves.toEqual({
      categories: [],
      total: 0,
      partial: true,
    });
  });

  it('不传类目时表示清全部', async () => {
    const cleared: string[][] = [];
    installModule({
      cacheUsage: async () => ({ categories: [], total: 0, partial: false }),
      clearCache: async categories => {
        cleared.push(categories);
      },
    });
    await clearCache();
    expect(cleared).toEqual([[]]);
  });

  it('传单个类目时只清这一类', async () => {
    const cleared: string[][] = [];
    installModule({
      cacheUsage: async () => ({ categories: [], total: 0, partial: false }),
      clearCache: async categories => {
        cleared.push(categories);
      },
    });
    await clearCache(['images']);
    expect(cleared).toEqual([['images']]);
  });
});
