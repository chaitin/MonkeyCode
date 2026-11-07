jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/native/qr-scanner', () => ({ decodeQrImage: jest.fn() }));
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { decodeQrImage } from '../src/native/qr-scanner';
import {
  COMMUNITY_QR_URL,
  COMMUNITY_LINK_CACHE_KEY,
  COMMUNITY_LINK_TTL,
  communityUrl,
  loadCommunityUrl,
  useCommunityLink,
} from '../src/store/community-link';
const URL_A = 'https://work.weixin.qq.com/gm/group-a';
const URL_B = 'https://qr.dingtalk.com/action/joingroup?code=b';
const originalFetch = global.fetch;
const fetchImage = jest.fn();
let now = 100_000_000;
beforeEach(async () => {
  await AsyncStorage.clear();
  now = 100_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  global.fetch = fetchImage;
  fetchImage.mockReset().mockResolvedValue({
    ok: true,
    headers: { get: () => null },
    arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer,
  });
  (decodeQrImage as jest.Mock).mockReset().mockResolvedValue(URL_A);
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});
const load = () => loadCommunityUrl(new AbortController().signal);
it('persists successful decoding for two days and refreshes only on the next read after expiry', async () => {
  expect(await load()).toBe(URL_A);
  expect(fetchImage).toHaveBeenCalledWith(
    COMMUNITY_QR_URL,
    expect.objectContaining({ credentials: 'omit' }),
  );
  fetchImage.mockClear();
  (decodeQrImage as jest.Mock).mockClear();
  now += COMMUNITY_LINK_TTL - 1;
  expect(await load()).toBe(URL_A);
  expect(fetchImage).not.toHaveBeenCalled();
  expect(decodeQrImage).not.toHaveBeenCalled();
  now += 1;
  (decodeQrImage as jest.Mock).mockResolvedValueOnce(URL_B);
  expect(await load()).toBe(URL_B);
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(
    JSON.parse((await AsyncStorage.getItem(COMMUNITY_LINK_CACHE_KEY))!).url,
  ).toBe(URL_B);
});
it('does not show an expired cached link after a failed fetch or decode', async () => {
  await AsyncStorage.setItem(
    COMMUNITY_LINK_CACHE_KEY,
    JSON.stringify({
      source: COMMUNITY_QR_URL,
      url: URL_A,
      updatedAt: now - COMMUNITY_LINK_TTL,
    }),
  );
  fetchImage.mockRejectedValueOnce(new Error('offline'));
  expect(await load()).toBeNull();
  (decodeQrImage as jest.Mock).mockRejectedValueOnce(new Error('bad image'));
  expect(await load()).toBeNull();
  (decodeQrImage as jest.Mock).mockResolvedValueOnce(null);
  expect(await load()).toBeNull();
});
it('a bad cache or future timestamp cannot prevent a fresh fetch', async () => {
  for (const raw of [
    'bad json',
    JSON.stringify({
      source: COMMUNITY_QR_URL,
      url: URL_A,
      updatedAt: now + 1,
    }),
  ]) {
    await AsyncStorage.setItem(COMMUNITY_LINK_CACHE_KEY, raw);
    expect(await load()).toBe(URL_A);
  }
  expect(fetchImage).toHaveBeenCalledTimes(2);
});
it('hides failed HTTP responses and never decodes an over-limit image', async () => {
  fetchImage.mockResolvedValueOnce({ ok: false });
  expect(await load()).toBeNull();
  fetchImage.mockResolvedValueOnce({
    ok: true,
    headers: { get: () => '3000000' },
  });
  expect(await load()).toBeNull();
  expect(decodeQrImage).not.toHaveBeenCalled();
});
test.each([
  URL_A,
  URL_B,
  'wxwork://jump?target=x',
  'dingtalk://dingtalkclient/page/link?url=x',
])('supports system-dispatched web and app links: %s', value =>
  expect(communityUrl(value)).toBe(value),
);
test.each([
  '',
  'not a url',
  // eslint-disable-next-line no-script-url -- Invalid QR fixture; it is never opened or evaluated.
  'javascript:alert(1)',
  'file:///private/file',
  'https://user:pass@example.com/',
  'https://example.com/\nother',
])('does not expose an invalid QR destination: %s', value =>
  expect(communityUrl(value)).toBeNull(),
);
it('aborts the in-flight request when settings closes and ignores late results', async () => {
  let finish!: (value: unknown) => void;
  fetchImage.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  function Entry() {
    return <Text>{useCommunityLink()}</Text>;
  }
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<Entry />);
  });
  const signal = fetchImage.mock.calls[0][1].signal;
  await act(async () => tree.unmount());
  expect(signal.aborted).toBe(true);
  await act(async () =>
    finish({
      ok: true,
      headers: { get: () => null },
      arrayBuffer: async () => new Uint8Array([1]).buffer,
    }),
  );
  expect(decodeQrImage).not.toHaveBeenCalled();
});
