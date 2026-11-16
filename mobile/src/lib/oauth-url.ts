/**
 * [INPUT]: 依赖 src/config 的回调地址与 src/lib/encoding 的随机溯源。
 * [OUTPUT]: 提供 PKCE 对生成、授权地址拼接与自定义 scheme 回调解析。
 * [POS]: OAuth 客户端的纯函数层；不发起网络请求，便于单测。
 * [PROTOCOL]: RFC 7636 S256；回调形状依据实测 launch_url。
 *
 * 注意：本文件**不能依赖 `URL` 解析自定义 scheme**。
 * React Native 的 URL polyfill（Libraries/Blob/URL.js）里 host 的正则是
 *   /^https?:\/\/(?:[^@]+@)?([^:/?#]+)/
 * 只认 http/https，对 `monkeyai-mobile://oauth/callback` 返回 host=""。
 * 所以这里用字符串拆分，行为在 Node 与 Hermes 下一致。
 */

import {
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
} from '../config';
import { base64UrlEncode, randomBytes, sha256, utf8 } from './encoding';
import { t } from '../i18n';

export interface PkcePair {
  /** 43 字符，base64url(32 随机字节) */
  verifier: string;
  /** 43 字符，base64url(sha256(verifier)) */
  challenge: string;
}

/** 生成一次登录用的 PKCE 对；verifier 必须是密码学安全随机值。 */
export function createPkce(): PkcePair {
  const verifier = base64UrlEncode(randomBytes(32));
  return { verifier, challenge: base64UrlEncode(sha256(utf8(verifier))) };
}

/** 生成 CSRF state；同样的随机源要求。 */
export function createState(): string {
  return base64UrlEncode(randomBytes(16));
}

/**
 * 拼授权地址。scope 用空格分隔且必须显式给出：
 * 服务端只按申请范围授予，缺省的 scope 拿不到 device:connect。
 */
export function authorizeUrl(options: {
  serverUrl: string;
  redirectUri?: string;
  challenge: string;
  state: string;
  scopes?: readonly string[];
}): string {
  const server = options.serverUrl.replace(/\/+$/, '');
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: OAUTH_CLIENT_ID,
    redirect_uri: options.redirectUri ?? OAUTH_REDIRECT_URI,
    code_challenge: options.challenge,
    code_challenge_method: 'S256',
    state: options.state,
  });
  const scopes = options.scopes ?? OAUTH_SCOPES;
  if (scopes.length) params.set('scope', scopes.join(' '));
  return `${server}/oauth/authorize?${params.toString()}`;
}

/** 拆出来的回调各部分。 */
export interface ParsedCallbackUrl {
  /** 含冒号，小写，如 `monkeyai-mobile:` */
  protocol: string;
  /** `://` 之后的第一个路径段，通常是 host，如 `oauth` */
  host: string;
  /** 其余路径，含前导斜杠，如 `/callback` */
  path: string;
  params: Record<string, string>;
}

const SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;

/**
 * 按字符串拆分自定义 scheme URL。
 *
 * `monkeyai-mobile://oauth/callback?code=x&state=y` 会拆成
 *   protocol = 'monkeyai-mobile:'
 *   host     = 'oauth'
 *   path     = '/callback'
 *   params   = { code: 'x', state: 'y' }
 *
 * 不用 `URL` 的原因见文件头。
 */
export function splitCallbackUrl(value: string): ParsedCallbackUrl | null {
  const match = SCHEME_PATTERN.exec(value);
  if (!match) return null;

  const protocol = `${match[1].toLowerCase()}:`;
  const rest = value.slice(match[0].length);
  if (!rest) return null;

  // 先切掉 query / fragment：fragment 里可能还有 ?，所以先找 #
  const hashAt = rest.indexOf('#');
  const beforeHash = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
  const queryAt = beforeHash.indexOf('?');
  const pathAndHost = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const query = queryAt >= 0 ? beforeHash.slice(queryAt + 1) : '';

  const slashAt = pathAndHost.indexOf('/');
  const host = slashAt >= 0 ? pathAndHost.slice(0, slashAt) : pathAndHost;
  const path = slashAt >= 0 ? pathAndHost.slice(slashAt) : '/';

  const params: Record<string, string> = {};
  if (query) {
    for (const pair of query.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
      const rawValue = eq >= 0 ? pair.slice(eq + 1) : '';
      try {
        // OAuth 的 state / code 都是 base64url，不需要还原 '+' 为空格
        params[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
      } catch {
        /* 非法百分号编码：原样保留，交给后续校验拒绝 */
        params[rawKey] = rawValue;
      }
    }
  }

  return { protocol, host, path, params };
}

/** 与登记值比较时用的规范形式：`scheme://host/path`，无 query。 */
function canonical(value: ParsedCallbackUrl): string {
  return `${value.protocol}//${value.host}${value.path}`;
}

/** 登记回调的规范形式，模块加载时算一次。 */
const REDIRECT_CANONICAL = (() => {
  const parsed = splitCallbackUrl(OAUTH_REDIRECT_URI);
  if (!parsed) throw new Error(t('vx.badOAuthUri', { uri: OAUTH_REDIRECT_URI }));
  return canonical(parsed);
})();

export type CallbackResult =
  | { kind: 'code'; code: string }
  | { kind: 'error'; error: string; description?: string };

/**
 * 解析自定义 scheme 回调。
 *
 * 返回 null 表示不是本客户端的回调（属于别的 scheme 或别的路径）。
 */
export function parseCallback(value: string): CallbackResult | null {
  const parsed = splitCallbackUrl(value);
  if (!parsed) return null;
  if (canonical(parsed) !== REDIRECT_CANONICAL) return null;

  const error = parsed.params.error;
  if (error) {
    const description = parsed.params.error_description;
    return description
      ? { kind: 'error', error, description }
      : { kind: 'error', error };
  }
  const code = parsed.params.code;
  if (!code) return null;
  return { kind: 'code', code };
}

/**
 * 校验回调的 state。服务端会原样回显，不比对就等于放弃 CSRF 防护。
 * 返回解析结果，state 不符时返回 null。
 */
export function acceptCallback(
  value: string,
  expectedState: string,
): CallbackResult | null {
  const parsed = splitCallbackUrl(value);
  if (!parsed) return null;
  if (canonical(parsed) !== REDIRECT_CANONICAL) return null;
  if (parsed.params.state !== expectedState) return null;
  return parseCallback(value);
}
