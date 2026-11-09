/**
 * [INPUT]: 依赖 src/api/pairing 的协议层与全局 fetch。
 * [OUTPUT]: 覆盖 join 响应归一、服务端地址拼接，以及轮询状态到判别联合的映射。
 * [POS]: 配对协议层的回归；不依赖真实服务器。
 */

import {
  joinPairing,
  pollPairingToken,
  PAIRING_GRANT_TYPE,
} from '../src/api/pairing';

const ID = '00000000-0000-4000-8000-00000000000a';
const SECRET = 'a'.repeat(43);
const CHALLENGE = 'c'.repeat(43);
const DEVICE_CODE = 'd'.repeat(43);

const device = {
  machineId: '00000000-0000-4000-8000-00000000000b',
  displayName: 'Pixel',
  platform: 'android' as const,
  osVersion: '14',
  arch: 'arm64-v8a',
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as Response;
}

describe('joinPairing', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('归一配对码与设备码', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), init: init as RequestInit });
      return jsonResponse(200, {
        user_code: 'ABCD-EFGH',
        device_code: DEVICE_CODE,
        expires_in: 60,
        interval: 5,
      });
    });

    const result = await joinPairing({
      serverUrl: 'https://work.chaitin.net/',
      pairingId: ID,
      secret: SECRET,
      challenge: CHALLENGE,
      device,
    });

    expect(result).toEqual({
      userCode: 'ABCD-EFGH',
      deviceCode: DEVICE_CODE,
      expiresIn: 60,
      interval: 5,
    });
    expect(calls[0].url).toBe(
      `https://work.chaitin.net/oauth/pairing/${ID}/join`,
    );
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({
      secret: SECRET,
      code_challenge: CHALLENGE,
      code_challenge_method: 'S256',
      platform: 'android',
    });
  });

  test('拒绝不合规的响应形状', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () =>
        jsonResponse(200, {
          user_code: 'ABCDEFGH',
          device_code: 'short',
          expires_in: 60,
          interval: 5,
        }),
      );
    await expect(
      joinPairing({
        serverUrl: 'https://a.test',
        pairingId: ID,
        secret: SECRET,
        challenge: CHALLENGE,
        device,
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('pollPairingToken', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('未批准映射为 pending', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () =>
        jsonResponse(400, {
          error: 'authorization_pending',
          error_description: '等待电脑确认',
        }),
      );
    await expect(
      pollPairingToken({
        serverUrl: 'https://a.test',
        deviceCode: DEVICE_CODE,
        verifier: 'v'.repeat(43),
      }),
    ).resolves.toEqual({ kind: 'pending' });
  });

  test('轮询过快映射为 slow_down', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () =>
        jsonResponse(400, { error: 'slow_down' }),
      );
    await expect(
      pollPairingToken({
        serverUrl: 'https://a.test',
        deviceCode: DEVICE_CODE,
        verifier: 'v'.repeat(43),
      }),
    ).resolves.toEqual({ kind: 'slow_down' });
  });

  test('批准后返回 token 与 scope', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), init: init as RequestInit });
      return jsonResponse(200, {
        access_token: 'access',
        refresh_token: 'refresh',
        token_type: 'Bearer',
        expires_in: 3600,
        grant_id: '00000000-0000-4000-8000-00000000000c',
        scope: 'device:connect files:read session:read',
      });
    });
    const result = await pollPairingToken({
      serverUrl: 'https://a.test',
      deviceCode: DEVICE_CODE,
      verifier: 'v'.repeat(43),
    });
    expect(result).toEqual({
      kind: 'token',
      token: {
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresIn: 3600,
        grantId: '00000000-0000-4000-8000-00000000000c',
        scopes: ['device:connect', 'files:read', 'session:read'],
      },
    });
    expect(calls[0].url).toBe('https://a.test/oauth/token');
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get('grant_type')).toBe(PAIRING_GRANT_TYPE);
    expect(form.get('code_verifier')).toBe('v'.repeat(43));
  });

  test('拒绝与过期分别映射', async () => {
    const cases: Array<[string, string]> = [
      ['access_denied', 'denied'],
      ['expired_token', 'expired'],
      ['invalid_grant', 'error'],
    ];
    for (const [code, kind] of cases) {
      jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () => jsonResponse(400, { error: code }));
      const result = await pollPairingToken({
        serverUrl: 'https://a.test',
        deviceCode: DEVICE_CODE,
        verifier: 'v'.repeat(43),
      });
      expect(result.kind).toBe(kind);
    }
  });
});
