import {
  clientFeed,
  joinClientFeed,
  parseClientUpdates,
} from '@monkeyai/protocol/client-updates';
import { readClientUpdates } from '../src/api/client-updates';

it('解析 online/offline 组件目录并拒绝非法地址', () => {
  const online = parseClientUpdates({
    mode: 'online',
    feed_urls: { desktop: 'https://release.test/desktop', mobile: 'https://release.test/mobile/' },
  });
  expect(online.state).toBe('valid');
  if (online.state !== 'valid') return;
  expect(online.value.feedUrls).toEqual({
    desktop: 'https://release.test/desktop/',
    mobile: 'https://release.test/mobile/',
  });
  expect(parseClientUpdates({ mode: 'offline', feed_urls: {} })).toEqual({
    state: 'valid',
    value: { mode: 'offline', feedUrls: {} },
  });
  expect(parseClientUpdates({ mode: 'always', feed_urls: {} }).state).toBe('invalid');
  expect(parseClientUpdates({ mode: 'online', feed_urls: { mobile: 'http://release.test/mobile/' } }).state).toBe('invalid');
  expect(parseClientUpdates({ mode: 'online', feed_urls: { mobile: 'https://user:pass@release.test/mobile/' } }).state).toBe('invalid');
  expect(parseClientUpdates(null)).toEqual({ state: 'absent' });
});

it('离线缺组件回退当前实例 /client-dl/，在线缺组件保留内置源', () => {
  const offline = { mode: 'offline' as const, feedUrls: {} };
  expect(clientFeed(offline, 'mobile', 'https://server.test/base')).toBe('https://server.test/base/client-dl/mobile/');
  expect(clientFeed(offline, 'desktop', 'https://server.test')).toBe('https://server.test/client-dl/desktop/');
  expect(clientFeed(offline, 'runtime', 'https://server.test')).toBe('https://server.test/client-dl/desktop/runtime/');
  expect(clientFeed({ mode: 'online', feedUrls: {} }, 'mobile', 'https://server.test')).toBeNull();
  expect(clientFeed({ mode: 'online', feedUrls: { mobile: 'https://feed.test/mobile/' } }, 'mobile', 'https://server.test')).toBe('https://feed.test/mobile/');
});

it('平台目录追加在组件根之后，不丢已有前缀', () => {
  expect(joinClientFeed('https://feed.test/releases/client-dist/desktop/', 'win7/x64')).toBe('https://feed.test/releases/client-dist/desktop/win7/x64/');
  expect(joinClientFeed('https://feed.test/desktop', 'mac/arm64')).toBe('https://feed.test/desktop/mac/arm64/');
  expect(() => joinClientFeed('https://feed.test/desktop/', '../escape')).toThrow('更新目标路径无效');
});

it('readClientUpdates 只读公开 branding，网络失败返回 unavailable', async () => {
  global.fetch = jest.fn(async (url: string) => ({
    url, status: 200, ok: true,
    text: async () => JSON.stringify({ client_updates: { mode: 'offline', feed_urls: {} } }),
  })) as unknown as typeof fetch;
  await expect(readClientUpdates('https://server.test')).resolves.toEqual({
    state: 'valid',
    value: { mode: 'offline', feedUrls: {} },
  });
  global.fetch = jest.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  await expect(readClientUpdates('https://server.test')).resolves.toEqual({ state: 'unavailable' });
});
