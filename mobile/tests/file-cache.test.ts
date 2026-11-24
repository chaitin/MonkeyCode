/**
 * [INPUT]: 依赖 src/lib/file-cache 的键推导。
 * [OUTPUT]: 覆盖缓存键的五要素与「缺一不可」的退化行为。
 * [POS]: 文件缓存的身份契约；改判定条件时先改这里。
 */

import { fileCacheKey } from '../src/lib/file-cache';

const BASE = {
  account: 'https://example.com#user-1',
  machineId: 'machine-1',
  path: 'home/me/notes.md',
  size: 1024,
  mtimeMs: 1_700_000_000_000,
};

describe('fileCacheKey', () => {
  it('同一份文件得到同一个键', () => {
    expect(fileCacheKey(BASE)).toBe(fileCacheKey({ ...BASE }));
  });

  it('内容是十六进制定长串，可直接当文件名', () => {
    const key = fileCacheKey(BASE);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('大小或修改时间变化都会换键：文件改了就不能命中旧副本', () => {
    const key = fileCacheKey(BASE)!;
    expect(fileCacheKey({ ...BASE, size: BASE.size + 1 })).not.toBe(key);
    expect(fileCacheKey({ ...BASE, mtimeMs: BASE.mtimeMs + 1 })).not.toBe(key);
  });

  it('换账号、换设备、换路径都换键', () => {
    const key = fileCacheKey(BASE)!;
    expect(fileCacheKey({ ...BASE, account: 'https://example.com#user-2' })).not.toBe(key);
    expect(fileCacheKey({ ...BASE, machineId: 'machine-2' })).not.toBe(key);
    expect(fileCacheKey({ ...BASE, path: 'home/me/other.md' })).not.toBe(key);
  });

  it('缺大小或修改时间时不缓存：宁可重下，也不能拿无法判断版本的键复用', () => {
    expect(fileCacheKey({ ...BASE, size: undefined })).toBeNull();
    expect(fileCacheKey({ ...BASE, mtimeMs: undefined })).toBeNull();
  });

  it('缺账号或设备时同样不缓存', () => {
    expect(fileCacheKey({ ...BASE, account: null })).toBeNull();
    expect(fileCacheKey({ ...BASE, machineId: '' })).toBeNull();
  });

  it('路径里的分隔符不会让两个不同组合撞键', () => {
    // 只靠字符串拼接时 "a/b"+size=1 与 "a"+"/b"+size=1 会得到同一串
    const one = fileCacheKey({ ...BASE, path: 'a/b' })!;
    const two = fileCacheKey({ ...BASE, path: 'a', size: 1 })!;
    expect(one).not.toBe(two);
  });
});
