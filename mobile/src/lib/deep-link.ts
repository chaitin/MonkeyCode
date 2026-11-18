/**
 * [INPUT]: 依赖 src/lib/qr-payload 的配对解析。
 * [OUTPUT]: 把任意深链分成 OAuth 回调、配对请求与忽略三类。
 * [POS]: 深链的唯一入口；AuthService 与界面都按这个结论分流。
 * [PROTOCOL]:
 *   1. 判定顺序固定：先认 OAuth 回调，再认配对链接，其余忽略。
 *   2. 只比较 scheme + host + path，不用 pathname 直觉：
 *      自定义 scheme 的 host 是真实段，`monkeyai-mobile://pair/scan` 的
 *      host 是 `pair`、path 是 `/scan`。
 *   3. 配对链接解析失败（参数不对、版本不对）与「不是配对链接」同待遇：
 *      都不弹界面，只记一条 warn。
 *   4. https 形式（官网 app-link/scan/）与自定义 scheme 共用同一套配对参数，
 *      分类结果也必须是 pair，不能当成未知深链丢掉。
 */

import { isPairLink, parsePairPayload, type PairPayload } from './qr-payload';

export type DeepLink =
  | { kind: 'oauth'; url: string }
  | { kind: 'pair'; payload: PairPayload }
  | { kind: 'ignore' };

const OAUTH_CALLBACK = 'monkeyai-mobile://oauth/callback';

export function classifyDeepLink(value: string): DeepLink {
  const raw = value.trim();
  if (raw === OAUTH_CALLBACK || raw.startsWith(`${OAUTH_CALLBACK}?`)) {
    return { kind: 'oauth', url: raw };
  }
  if (isPairLink(raw)) {
    const payload = parsePairPayload(raw);
    return payload ? { kind: 'pair', payload } : { kind: 'ignore' };
  }
  return { kind: 'ignore' };
}
