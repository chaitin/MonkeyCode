/**
 * [INPUT]: 依赖 src/lib/oauth-url 与实测的回调地址形状。
 * [OUTPUT]: 验证 PKCE 生成、授权地址参数与自定义 scheme 回调解析。
 * [POS]: 登录纯函数层回归；这里的错误会让登录静默失败且难定位。
 * [PROTOCOL]: RFC 7636；回调形状见 docs/IMPLEMENTATION-NOTES.md 2.1 第 ④ 步。
 */

import {
  acceptCallback,
  authorizeUrl,
  createPkce,
  createState,
  parseCallback,
  splitCallbackUrl,
} from '../src/lib/oauth-url';
import {
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
} from '../src/config';

const SERVER = 'http://115.159.57.250';

// 实测 launch_url（JSON 里的 & 已被解码）
const EXAMPLE_CALLBACK =
  'monkeyai-mobile://oauth/callback?code=EXAMPLECODE_doNotUse_0123456789abcdefghij&state=probe5';
const EXAMPLE_CODE = 'EXAMPLECODE_doNotUse_0123456789abcdefghij';

describe('createPkce', () => {
  it('verifier 与 challenge 都是 43 字符 base64url', () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('每次生成都不同', () => {
    const a = createPkce();
    const b = createPkce();
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.challenge).not.toBe(b.challenge);
  });

  it('challenge 是 verifier 的 S256 摘要', () => {
    const { verifier, challenge } = createPkce();
    // 独立重算，不复用被测函数的内部实现
    const { createHash } = require('node:crypto');
    const expected = createHash('sha256')
      .update(verifier, 'utf8')
      .digest('base64url');
    expect(challenge).toBe(expected);
  });
});

describe('createState', () => {
  it('是 22 字符 base64url（16 字节）', () => {
    expect(createState()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('每次不同', () => {
    expect(createState()).not.toBe(createState());
  });
});

describe('authorizeUrl', () => {
  const url = new URL(
    authorizeUrl({
      serverUrl: SERVER,
      challenge: 'CHALLENGE',
      state: 'STATE',
    }),
  );

  it('指向 /oauth/authorize', () => {
    expect(url.origin).toBe(SERVER);
    expect(url.pathname).toBe('/oauth/authorize');
  });

  it('包含 PKCE 必需参数', () => {
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe(OAUTH_CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(OAUTH_REDIRECT_URI);
    expect(url.searchParams.get('code_challenge')).toBe('CHALLENGE');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('STATE');
  });

  it('scope 以空格分隔且与常量一致', () => {
    expect(url.searchParams.get('scope')).toBe(OAUTH_SCOPES.join(' '));
    expect(url.searchParams.get('scope')?.split(' ')).toEqual([
      ...OAUTH_SCOPES,
    ]);
  });

  it('scope 必须显式给出：缺省时服务端只给基础授权，拿不到 device:connect', () => {
    const scoped = url.searchParams.get('scope') ?? '';
    expect(scoped).toContain('device:connect');
  });

  it('服务端地址末尾多余斜杠不会产生双斜杠', () => {
    const withSlash = new URL(
      authorizeUrl({
        serverUrl: SERVER + '///',
        challenge: 'C',
        state: 'S',
      }),
    );
    expect(withSlash.pathname).toBe('/oauth/authorize');
    expect(withSlash.href).not.toContain('//oauth');
  });

  it('可覆盖回调地址与 scope（供测试与将来扩展）', () => {
    const custom = new URL(
      authorizeUrl({
        serverUrl: SERVER,
        redirectUri: 'http://127.0.0.1:18999/oauth/callback',
        challenge: 'C',
        state: 'S',
        scopes: ['session:read'],
      }),
    );
    expect(custom.searchParams.get('redirect_uri')).toBe(
      'http://127.0.0.1:18999/oauth/callback',
    );
    expect(custom.searchParams.get('scope')).toBe('session:read');
  });

  it('scope 为空数组时不写该参数', () => {
    const empty = new URL(
      authorizeUrl({
        serverUrl: SERVER,
        challenge: 'C',
        state: 'S',
        scopes: [],
      }),
    );
    expect(empty.searchParams.has('scope')).toBe(false);
  });
});

describe('parseCallback', () => {
  it('解析实测回调，取出 code 与 state', () => {
    const result = parseCallback(EXAMPLE_CALLBACK);
    expect(result).toEqual({ kind: 'code', code: EXAMPLE_CODE });
  });

  it('识别自定义 scheme 的结构：oauth 是 host，/callback 是路径', () => {
    // 这是最容易写错的地方
    const url = new URL(EXAMPLE_CALLBACK);
    expect(url.protocol).toBe('monkeyai-mobile:');
    expect(url.host).toBe('oauth');
    expect(url.pathname).toBe('/callback');
    // 拼起来才等于登记值
    expect(`${url.protocol}//${url.host}${url.pathname}`).toBe(
      OAUTH_REDIRECT_URI,
    );
  });

  it('解析取消授权错误', () => {
    expect(
      parseCallback(
        'monkeyai-mobile://oauth/callback?error=access_denied&state=s',
      ),
    ).toEqual({ kind: 'error', error: 'access_denied' });
  });

  it('带 error_description 时一并返回', () => {
    expect(
      parseCallback(
        'monkeyai-mobile://oauth/callback?error=invalid_scope&error_description=bad',
      ),
    ).toEqual({
      kind: 'error',
      error: 'invalid_scope',
      description: 'bad',
    });
  });

  it('拒绝其他 scheme', () => {
    expect(parseCallback('monkeyai://oauth/callback?code=x')).toBeNull();
    expect(parseCallback('https://evil.example.com/oauth/callback?code=x')).toBeNull();
  });

  it('拒绝路径不匹配的回调（实测 ://open 会被服务端 400）', () => {
    expect(parseCallback('monkeyai-mobile://open?code=x')).toBeNull();
    expect(parseCallback('monkeyai-mobile://oauth/other?code=x')).toBeNull();
  });

  it('没有 code 也没有 error 时返回 null', () => {
    expect(parseCallback('monkeyai-mobile://oauth/callback')).toBeNull();
    expect(parseCallback('monkeyai-mobile://oauth/callback?state=s')).toBeNull();
  });

  it('非法 URL 返回 null 而不抛错', () => {
    expect(parseCallback('not a url')).toBeNull();
    expect(parseCallback('')).toBeNull();
  });
});

describe('acceptCallback', () => {
  it('state 匹配时接受', () => {
    expect(acceptCallback(EXAMPLE_CALLBACK, 'probe5')).toEqual({
      kind: 'code',
      code: EXAMPLE_CODE,
    });
  });

  it('state 不匹配时拒绝（CSRF 防护）', () => {
    expect(acceptCallback(EXAMPLE_CALLBACK, 'other')).toBeNull();
    expect(acceptCallback(EXAMPLE_CALLBACK, '')).toBeNull();
  });

  it('缺少 state 时拒绝', () => {
    expect(
      acceptCallback('monkeyai-mobile://oauth/callback?code=x', 'anything'),
    ).toBeNull();
  });

  it('错误回调也要求 state 匹配', () => {
    const url = 'monkeyai-mobile://oauth/callback?error=access_denied&state=s';
    expect(acceptCallback(url, 's')).toEqual({
      kind: 'error',
      error: 'access_denied',
    });
    expect(acceptCallback(url, 'other')).toBeNull();
  });

  it('非本客户端回调直接拒绝，不看 state', () => {
    expect(
      acceptCallback('monkeyai://oauth/callback?code=x&state=s', 's'),
    ).toBeNull();
  });
});

/**
 * React Native 的 URL polyfill 只认 http/https（见 Libraries/Blob/URL.js 里
 * host 的正则 /^https?:\/\/(?:[^@]+@)?([^:/?#]+)/），对自定义 scheme 的
 * host 返回空串。所以回调解析不能依赖 URL，必须走字符串拆分。
 * 这组用例把「不依赖 URL」这一点固化下来。
 */
describe('splitCallbackUrl（不依赖 URL 实现）', () => {
  it('拆出 protocol / host / path / params', () => {
    const parsed = splitCallbackUrl(EXAMPLE_CALLBACK);
    expect(parsed).not.toBeNull();
    expect(parsed!.protocol).toBe('monkeyai-mobile:');
    expect(parsed!.host).toBe('oauth');
    expect(parsed!.path).toBe('/callback');
    expect(parsed!.params.code).toBe(EXAMPLE_CODE);
    expect(parsed!.params.state).toBe('probe5');
  });

  it('scheme 归一为小写，host 保留原样', () => {
    const parsed = splitCallbackUrl('MonkeyAI-Mobile://oauth/callback');
    expect(parsed!.protocol).toBe('monkeyai-mobile:');
    expect(parsed!.host).toBe('oauth');
  });

  it('没有查询串时 params 为空', () => {
    const parsed = splitCallbackUrl('monkeyai-mobile://oauth/callback');
    expect(parsed!.params).toEqual({});
    expect(parsed!.path).toBe('/callback');
  });

  it('参数值里的百分号编码会被还原', () => {
    const parsed = splitCallbackUrl(
      'monkeyai-mobile://oauth/callback?error=access_denied&error_description=a%20b',
    );
    expect(parsed!.params.error_description).toBe('a b');
  });

  it('state 里的 base64url 字符原样保留，不被当成空格', () => {
    const parsed = splitCallbackUrl(
      'monkeyai-mobile://oauth/callback?state=a-b_c.d~e',
    );
    // 注意：URLSearchParams 会把 '+' 变成空格，这里不会
    expect(parsed!.params.state).toBe('a-b_c.d~e');
  });

  it('多段路径保留完整', () => {
    const parsed = splitCallbackUrl('scheme://host/a/b/c?x=1');
    expect(parsed!.host).toBe('host');
    expect(parsed!.path).toBe('/a/b/c');
  });

  it('fragment 被丢弃，且不会被当成查询串', () => {
    const parsed = splitCallbackUrl('scheme://host/p?x=1#frag?y=2');
    expect(parsed!.params.x).toBe('1');
    expect(parsed!.params.y).toBeUndefined();
  });

  it('没有 // 的字符串返回 null', () => {
    expect(splitCallbackUrl('monkeyai-mobile:oauth/callback')).toBeNull();
    expect(splitCallbackUrl('not a url')).toBeNull();
    expect(splitCallbackUrl('')).toBeNull();
  });

  it('非法百分号编码不抛错', () => {
    expect(() => splitCallbackUrl('s://h/p?x=%ZZ')).not.toThrow();
  });
});
