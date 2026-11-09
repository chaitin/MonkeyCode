/** Persistence, isolation, successful-refresh windows and delayed-result protection. */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ResourceCache,
  RESOURCE_AUTO_REFRESH_MS,
  RESOURCE_MANUAL_REFRESH_MS,
  RESOURCE_RECENT_MESSAGE,
} from '../src/store/resource-cache';
const cache = () =>
  new ResourceCache<string[]>(
    'test',
    (value): value is string[] =>
      Array.isArray(value) && value.every(x => typeof x === 'string'),
  );
let now = 2_000_000_000_000;
beforeEach(async () => {
  now = 2_000_000_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  await AsyncStorage.clear();
});
afterEach(() => jest.restoreAllMocks());

test('restores successful data and freshness on cold start; automatic recovery skips within one hour', async () => {
  const first = cache();
  const load = jest.fn(async () => ['first']);
  await first.refresh('account/device', load);
  const restarted = cache();
  now += RESOURCE_AUTO_REFRESH_MS - 1;
  await restarted.refresh('account/device', load);
  expect(restarted.snapshot('account/device').value).toEqual(['first']);
  expect(load).toHaveBeenCalledTimes(1);
  now++;
  load.mockResolvedValue(['updated']);
  await restarted.refresh('account/device', load);
  expect(load).toHaveBeenCalledTimes(2);
  expect(restarted.snapshot('account/device').value).toEqual(['updated']);
});
test('manual refresh allows exactly 30 seconds after a success, including after restart', async () => {
  const first = cache();
  const load = jest.fn(async () => ['first']);
  await first.refresh('a', load);
  const restarted = cache();
  now += RESOURCE_MANUAL_REFRESH_MS - 1;
  await expect(restarted.refresh('a', load, 'manual')).rejects.toThrow(
    RESOURCE_RECENT_MESSAGE,
  );
  expect(load).toHaveBeenCalledTimes(1);
  now++;
  await restarted.refresh('a', load, 'manual');
  expect(load).toHaveBeenCalledTimes(2);
});
test('failed refresh retains visible/disk data, does not advance freshness, and can retry immediately', async () => {
  const store = cache();
  await store.refresh('a', async () => ['cached']);
  const updatedAt = store.snapshot('a').updatedAt;
  now += RESOURCE_AUTO_REFRESH_MS;
  const fail = async () => {
    throw new Error('offline');
  };
  await expect(store.refresh('a', fail)).rejects.toThrow('offline');
  expect(store.snapshot('a').value).toEqual(['cached']);
  expect(store.snapshot('a').updatedAt).toBe(updatedAt);
  expect(store.snapshot('a').loading).toBe(false);
  await store.refresh('a', async () => ['recovered'], 'manual');
  expect(store.snapshot('a').value).toEqual(['recovered']);
});
test('account, server and device keys never share snapshots', async () => {
  const store = cache();
  await store.refresh('server/a/device1', async () => ['private']);
  for (const key of [
    'server/b/device1',
    'other/a/device1',
    'server/a/device2',
  ]) {
    await store.hydrate(key);
    expect(store.snapshot(key).value).toBeNull();
  }
});
test('deduplicates concurrent loads across pages and background recovery', async () => {
  const store = cache();
  let finish!: (value: string[]) => void;
  const load = jest.fn(
    () =>
      new Promise<string[]>(resolve => {
        finish = resolve;
      }),
  );
  const first = store.refresh('a', load);
  const second = store.refresh('a', load);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
  finish(['new']);
  await Promise.all([first, second]);
  expect(store.snapshot('a').loading).toBe(false);
});
test('a delayed read cannot overwrite a post-write invalidation or its disk snapshot', async () => {
  const store = cache();
  let finish!: (value: string[]) => void;
  const old = store.refresh(
    'a',
    () =>
      new Promise<string[]>(resolve => {
        finish = resolve;
      }),
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  store.invalidate('a');
  await store.refresh('a', async () => ['after write'], 'force');
  finish(['stale']);
  await old;
  expect(store.snapshot('a').value).toEqual(['after write']);
  const restarted = cache();
  await restarted.hydrate('a');
  expect(restarted.snapshot('a').value).toEqual(['after write']);
});
test('corrupt local data falls back to a remote read', async () => {
  await AsyncStorage.setItem('ai-resources.v1.test.a', '{bad json');
  const store = cache();
  await store.refresh('a', async () => ['valid']);
  expect(store.snapshot('a').value).toEqual(['valid']);
});
test('stale automatic checks keep cached content and errors silent; a manual read is visible', async () => {
  const store = cache();
  await store.refresh('a', async () => ['cached']);
  now += RESOURCE_AUTO_REFRESH_MS;
  let fail!: (error: Error) => void;
  const pending = store.refresh(
    'a',
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(store.snapshot('a')).toMatchObject({
    value: ['cached'],
    loading: true,
    silent: true,
  });
  fail(new Error('offline'));
  await expect(pending).rejects.toThrow('offline');
  expect(store.snapshot('a').error).toBeNull();
  const manual = store.refresh(
    'a',
    async () => {
      throw new Error('manual error');
    },
    'manual',
  );
  await expect(manual).rejects.toThrow('manual error');
  expect(store.snapshot('a').error?.message).toBe('manual error');
});
