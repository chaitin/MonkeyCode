// 续期与撤销用到的 OAuth 端点（docs/RUNTIME-ARCHITECTURE.md 第 7 节）。授权码登录还在 main（apps/desktop/src/main/oauth.ts），Go 阶段一起搬进 runtime。
// 端点优先从 /.well-known/oauth-authorization-server 发现，但只接受和服务器同源的地址，配错时退回约定路径。

export const CLIENT_ID = 'monkeyai-desktop'
const HTTP_TIMEOUT_MS = 15_000

export interface TokenSet {
  accessToken: string
  refreshToken: string
  /** ISO 时间；access token 到期时刻 */
  expiresAt: string
}

export interface OAuthEndpoints {
  token: string
  revoke: string
  /** 服务器明确答复过（有元数据，或没有这个端点）；网络不通时退回约定路径，但这个结果不该被缓存 */
  settled: boolean
}

export class OAuthError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'OAuthError'
    this.code = code
  }
}

export function isTokenSet(value: unknown): value is TokenSet {
  const tokens = value as Partial<TokenSet> | null
  return typeof tokens?.accessToken === 'string' && typeof tokens.refreshToken === 'string' && typeof tokens.expiresAt === 'string' && Number.isFinite(Date.parse(tokens.expiresAt))
}

export async function discoverEndpoints(serverUrl: string): Promise<OAuthEndpoints> {
  const fallback: OAuthEndpoints = { token: `${serverUrl}/oauth/token`, revoke: `${serverUrl}/oauth/revoke`, settled: true }
  let response: Response
  try {
    response = await fetch(`${serverUrl}/.well-known/oauth-authorization-server`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
  } catch {
    return { ...fallback, settled: false }
  }
  try {
    if (!response.ok) return fallback
    const metadata = (await response.json()) as Record<string, unknown>
    const origin = new URL(serverUrl).origin
    const sameOrigin = (url: unknown): url is string => typeof url === 'string' && URL.canParse(url) && new URL(url).origin === origin
    if (!sameOrigin(metadata.token_endpoint)) return fallback
    return { token: metadata.token_endpoint, revoke: sameOrigin(metadata.revocation_endpoint) ? metadata.revocation_endpoint : fallback.revoke, settled: true }
  } catch {
    return fallback
  }
}

export async function refreshTokens(endpoints: OAuthEndpoints, refreshToken: string): Promise<TokenSet> {
  const response = await fetch(endpoints.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refreshToken }).toString(),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
  // 错误描述可能回显请求内容，只留错误码
  if (!response.ok) throw new OAuthError(typeof body.error === 'string' ? body.error : `http_${response.status}`, `token endpoint returned ${response.status}`)
  if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') throw new OAuthError('invalid_token_response', 'token response is missing access_token or refresh_token')
  const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 1800
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() }
}

/** 撤销失败不影响本地退出 */
export async function revokeToken(endpoints: OAuthEndpoints, token: string): Promise<void> {
  try {
    await fetch(endpoints.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token, client_id: CLIENT_ID }).toString(),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch {
    // 网络不通也照样退出
  }
}
