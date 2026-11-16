/**
 * [INPUT]: 依赖 src/lib/deep-link 的分类与 src/lib/qr-payload 的解析。
 * [OUTPUT]: 覆盖 OAuth 回调、配对链接与未知链接三种分流结果。
 * [POS]: 深链分流回归；保证两种自定义 scheme 路径互不误判。
 */

import { classifyDeepLink } from '../src/lib/deep-link';

const ID = '00000000-0000-4000-8000-00000000000a';
const SECRET = 'a'.repeat(43);

function pairLink(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    v: '1',
    server: 'https://work.chaitin.net',
    id: ID,
    secret: SECRET,
    ...overrides,
  });
  return `monkeyai-mobile://pair/scan?${params.toString()}`;
}

describe('classifyDeepLink', () => {
  test('识别 OAuth 回调', () => {
    const link = classifyDeepLink(
      'monkeyai-mobile://oauth/callback?code=x&state=y',
    );
    expect(link.kind).toBe('oauth');
  });

  test('识别配对链接并给出解析结果', () => {
    const link = classifyDeepLink(pairLink());
    expect(link.kind).toBe('pair');
    if (link.kind === 'pair') {
      expect(link.payload.pairingId).toBe(ID);
      expect(link.payload.serverUrl).toBe('https://work.chaitin.net');
    }
  });

  test('识别官网 https 形式的配对链接', () => {
    const link = classifyDeepLink(
      pairLink().replace(
        'monkeyai-mobile://pair/scan',
        'https://work.baizhi.cloud/app-link/scan/',
      ),
    );
    expect(link.kind).toBe('pair');
    if (link.kind === 'pair') {
      expect(link.payload.pairingId).toBe(ID);
    }
  });

  test('配对链接解析失败时忽略，不退化成 OAuth', () => {
    expect(classifyDeepLink(pairLink({ v: '2' })).kind).toBe('ignore');
    expect(classifyDeepLink(pairLink({ id: 'x' })).kind).toBe('ignore');
    expect(classifyDeepLink(`${pairLink()}&extra=1`).kind).toBe('ignore');
  });

  test('忽略未知 scheme 与相似路径', () => {
    expect(classifyDeepLink('https://example.com').kind).toBe('ignore');
    expect(
      classifyDeepLink(
        pairLink().replace(
          'monkeyai-mobile://pair/scan',
          'https://work.baizhi.cloud/app-link/scan/other',
        ),
      ).kind,
    ).toBe('ignore');
    expect(classifyDeepLink('monkeyai-mobile://pair/other?v=1').kind).toBe(
      'ignore',
    );
    expect(classifyDeepLink('monkeyai-mobile://oauth/other?code=x').kind).toBe(
      'ignore',
    );
  });
});
