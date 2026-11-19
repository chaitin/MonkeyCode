/**
 * [INPUT]: 依赖 src/lib/qr-payload 的纯解析。
 * [OUTPUT]: 覆盖合法链接、未知 scheme、未知参数、异常协议与非法 id/secret。
 * [POS]: 三种配对输入（扫码 / 深链 / 粘贴）共同的数据边界回归。
 */

import {
  APP_LINK_PAIR_URL,
  PAIR_SCHEME,
  isAppDownloadQr,
  isPairLink,
  parsePairPayload,
} from '../src/lib/qr-payload';

const ID = '00000000-0000-4000-8000-00000000000a';
const SECRET = 'a'.repeat(43);

function payload(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    v: '1',
    server: 'https://work.chaitin.net',
    id: ID,
    secret: SECRET,
    ...overrides,
  });
  return `${PAIR_SCHEME}?${params.toString()}`;
}

describe('parsePairPayload', () => {
  test('接受合法配对链接', () => {
    expect(parsePairPayload(payload())).toEqual({
      serverUrl: 'https://work.chaitin.net',
      pairingId: ID,
      secret: SECRET,
    });
  });

  test('接受官网 https 形式的配对链接', () => {
    expect(
      parsePairPayload(payload().replace(PAIR_SCHEME, APP_LINK_PAIR_URL)),
    ).toEqual({
      serverUrl: 'https://work.chaitin.net',
      pairingId: ID,
      secret: SECRET,
    });
    expect(
      parsePairPayload(
        payload().replace(
          PAIR_SCHEME,
          APP_LINK_PAIR_URL.replace(/\/$/, ''),
        ),
      ),
    ).toEqual({
      serverUrl: 'https://work.chaitin.net',
      pairingId: ID,
      secret: SECRET,
    });
  });

  test('去掉服务端尾部斜杠', () => {
    expect(
      parsePairPayload(payload({ server: 'https://work.chaitin.net/' }))
        ?.serverUrl,
    ).toBe('https://work.chaitin.net');
  });

  test('拒绝其他 scheme', () => {
    expect(
      parsePairPayload(payload().replace(PAIR_SCHEME, 'monkeyai://pair/scan')),
    ).toBeNull();
    expect(
      parsePairPayload(payload().replace('monkeyai-mobile', 'https')),
    ).toBeNull();
  });

  test('拒绝未知参数与重复参数', () => {
    expect(parsePairPayload(`${payload()}&extra=1`)).toBeNull();
    expect(parsePairPayload(`${payload()}&id=${ID}`)).toBeNull();
  });

  test('拒绝非 http(s) 或带用户信息的服务端', () => {
    expect(
      parsePairPayload(payload({ server: 'file:///etc/passwd' })),
    ).toBeNull();
    expect(
      parsePairPayload(payload({ server: 'https://user@work.chaitin.net' })),
    ).toBeNull();
    expect(
      parsePairPayload(payload({ server: 'https://work.chaitin.net?x=1' })),
    ).toBeNull();
  });

  test('拒绝未知版本、非规范 uuid 与过短 secret', () => {
    expect(parsePairPayload(payload({ v: '2' }))).toBeNull();
    expect(parsePairPayload(payload({ id: 'x' }))).toBeNull();
    expect(parsePairPayload(payload({ id: ID.toUpperCase() }))).toBeNull();
    expect(parsePairPayload(payload({ secret: 'short' }))).toBeNull();
  });

  test('拒绝非法百分号编码', () => {
    expect(
      parsePairPayload(
        `${PAIR_SCHEME}?v=1&server=%E0%A4%A&id=${ID}&secret=${SECRET}`,
      ),
    ).toBeNull();
  });

  test('isPairLink 只认本 App 的配对路径', () => {
    expect(isPairLink(payload())).toBe(true);
    expect(
      isPairLink(payload().replace(PAIR_SCHEME, APP_LINK_PAIR_URL)),
    ).toBe(true);
    expect(
      isPairLink(
        payload().replace(PAIR_SCHEME, APP_LINK_PAIR_URL.replace(/\/$/, '')),
      ),
    ).toBe(true);
    expect(isPairLink('monkeyai-mobile://oauth/callback?code=x')).toBe(false);
    expect(isPairLink('monkeyai-mobile://pair/other?v=1')).toBe(false);
    expect(
      isPairLink(
        payload().replace(PAIR_SCHEME, 'https://evil.example/app-link/scan'),
      ),
    ).toBe(false);
    expect(
      isPairLink(
        payload().replace(
          PAIR_SCHEME,
          'https://work.baizhi.cloud/app-link/scan/other',
        ),
      ),
    ).toBe(false);
  });
});

describe('isAppDownloadQr', () => {
  test('识别桌面端配对弹层第一步的下载码', () => {
    // 与 apps/web/src/shared/links.ts 的 MOBILE_APP_DOWNLOAD_URL 一致
    expect(isAppDownloadQr('https://work.baizhi.cloud/#clients')).toBe(true);
  });

  test('忽略尾斜杠、utm 来源参数与路径大小写差异', () => {
    for (const value of [
      'https://work.baizhi.cloud/#clients',
      'https://work.baizhi.cloud#clients',
      'https://work.baizhi.cloud/#Clients',
      'https://www.work.baizhi.cloud/#clients',
      'https://work.baizhi.cloud/#clients?utm_source=monkeyai-desktop',
      'https://work.baizhi.cloud/clients',
      '  https://work.baizhi.cloud/#clients  ',
    ]) {
      expect(isAppDownloadQr(value)).toBe(true);
    }
  });

  test('登录二维码与其他网址都不算下载码', () => {
    for (const value of [
      payload(),
      'https://work.baizhi.cloud/',
      'https://work.baizhi.cloud/#other',
      'https://evil.example/#clients',
      'not a url',
      '',
    ]) {
      expect(isAppDownloadQr(value)).toBe(false);
    }
  });
});
