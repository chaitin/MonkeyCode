import { createHash, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { app, BrowserWindow, shell } from 'electron'
import type { AuthUser } from '@monkeyai/host-bridge'
import { errorPage, successPage } from './oauth-page'

// 桌面端的 OAuth 授权码 + PKCE（RFC 8252 loopback 回调）。
//
//   1. 在 127.0.0.1 随机端口监听 /oauth/callback
//   2. 系统浏览器打开 {server}/oauth/authorize?...&redirect_uri=http://127.0.0.1:{port}/oauth/callback
//   3. 服务端登录页完成后 302 回 loopback，带 code + state
//   4. POST {server}/oauth/token 用 code_verifier 换 token
//   5. GET {server}/api/agent/v1/me 取用户
//
// 端点优先从 /.well-known/oauth-authorization-server 发现，但只接受和服务器同源的地址，
// 服务端 MONKEYAI_PUBLIC_URL 配错时退回约定路径而不是把用户带去别的主机。

export const CLIENT_ID = 'monkeyai-desktop'
const CALLBACK_PATH = '/oauth/callback'
const LOGIN_TIMEOUT_MS = 5 * 60_000
const HTTP_TIMEOUT_MS = 15_000

export interface TokenSet {
  accessToken: string
  refreshToken: string
  /** ISO 时间；access token 到期时刻 */
  expiresAt: string
}

export interface OAuthEndpoints {
  authorize: string
  token: string
  revoke: string
}

export class OAuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'OAuthError'
  }
}

const b64url = (buf: Buffer) => buf.toString('base64url')

export async function discoverEndpoints(serverUrl: string): Promise<OAuthEndpoints> {
  const fallback: OAuthEndpoints = {
    authorize: `${serverUrl}/oauth/authorize`,
    token: `${serverUrl}/oauth/token`,
    revoke: `${serverUrl}/oauth/revoke`,
  }
  try {
    const r = await fetch(`${serverUrl}/.well-known/oauth-authorization-server`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
    if (!r.ok) return fallback
    const m = (await r.json()) as Record<string, unknown>
    const origin = new URL(serverUrl).origin
    const sameOrigin = (u: unknown): u is string => typeof u === 'string' && new URL(u).origin === origin
    if (!sameOrigin(m.authorization_endpoint) || !sameOrigin(m.token_endpoint)) {
      console.warn('[oauth] metadata endpoints are not same-origin with server, using default paths')
      return fallback
    }
    return {
      authorize: m.authorization_endpoint,
      token: m.token_endpoint,
      revoke: sameOrigin(m.revocation_endpoint) ? m.revocation_endpoint : fallback.revoke,
    }
  } catch {
    return fallback
  }
}

async function tokenRequest(endpoint: string, form: Record<string, string>): Promise<TokenSet> {
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  const body = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok) {
    throw new OAuthError(String(body.error ?? `http_${r.status}`), String(body.error_description ?? `token endpoint returned ${r.status}`))
  }
  if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') {
    throw new OAuthError('invalid_token_response', 'token 响应缺少 access_token / refresh_token')
  }
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 1800
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
  }
}

export function refreshTokens(endpoints: OAuthEndpoints, refreshToken: string): Promise<TokenSet> {
  return tokenRequest(endpoints.token, { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: refreshToken })
}

/** 撤销失败不影响本地退出，静默 */
export async function revokeToken(endpoints: OAuthEndpoints, token: string): Promise<void> {
  try {
    await fetch(endpoints.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token, client_id: CLIENT_ID }).toString(),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch {
    /* 网络不通也照样退出 */
  }
}

export async function fetchMe(serverUrl: string, accessToken: string): Promise<AuthUser> {
  const r = await fetch(`${serverUrl}/api/agent/v1/me`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  if (!r.ok) throw new OAuthError(`me_${r.status}`, `获取用户信息失败（${r.status}）`)
  const u = (await r.json()) as Record<string, unknown>
  if (typeof u.id !== 'string' || !u.id) throw new OAuthError('invalid_user', '用户信息缺少 id')
  const user: AuthUser = { id: u.id, name: typeof u.name === 'string' && u.name ? u.name : u.id }
  if (typeof u.email === 'string' && u.email) user.email = u.email
  if (typeof u.avatar_url === 'string' && u.avatar_url) user.avatarUrl = u.avatar_url
  return user
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' })
  res.end(html)
}

/** 浏览器那边完成后把应用窗口拉回前台，用户不用自己切回来 */
function bringAppToFront(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  app.focus({ steal: true })
}

let active: { cancel: (code: string, message: string) => void } | null = null

/** 取消正在等待浏览器回调的登录 */
export function cancelLogin(): void {
  active?.cancel('cancelled', '登录已取消')
}

export interface LoginResult {
  user: AuthUser
  tokens: TokenSet
  endpoints: OAuthEndpoints
}

export async function loginWithBrowser(serverUrl: string): Promise<LoginResult> {
  cancelLogin()
  const endpoints = await discoverEndpoints(serverUrl)

  const state = b64url(randomBytes(32))
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())

  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as AddressInfo).port
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`

  const authorizeUrl = new URL(endpoints.authorize)
  authorizeUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString()

  const code = await new Promise<string>((resolve, reject) => {
    let done = false
    const finish = (err: Error | null, value?: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      active = null
      server.close()
      server.closeAllConnections()
      if (err) reject(err)
      else resolve(value!)
    }
    const timer = setTimeout(() => finish(new OAuthError('timeout', '登录超时，请重试')), LOGIN_TIMEOUT_MS)
    active = { cancel: (c, m) => finish(new OAuthError(c, m)) }

    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { connection: 'close' }).end()
        return
      }
      const q = url.searchParams
      if (q.get('state') !== state) {
        sendHtml(res, 400, errorPage('回调的 state 不匹配'))
        finish(new OAuthError('state_mismatch', '回调 state 不匹配'))
        return
      }
      const error = q.get('error')
      if (error) {
        const desc = q.get('error_description') ?? error
        sendHtml(res, 400, errorPage(desc))
        finish(new OAuthError(error, desc))
        return
      }
      const c = q.get('code')
      if (!c) {
        sendHtml(res, 400, errorPage('回调缺少授权码'))
        finish(new OAuthError('missing_code', '回调缺少授权码'))
        return
      }
      sendHtml(res, 200, successPage())
      bringAppToFront()
      finish(null, c)
    })

    // MONKEYAI_OAUTH_NO_BROWSER=1：不开浏览器，只把授权地址打到日志（自动化测试用）
    if (process.env.MONKEYAI_OAUTH_NO_BROWSER) {
      console.log(`[oauth] authorize url: ${authorizeUrl}`)
    } else {
      shell.openExternal(authorizeUrl.toString()).catch((err: Error) => finish(new OAuthError('open_browser', `无法打开浏览器：${err.message}`)))
    }
  })

  const tokens = await tokenRequest(endpoints.token, {
    grant_type: 'authorization_code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    code,
    code_verifier: verifier,
  })
  const user = await fetchMe(serverUrl, tokens.accessToken)
  return { user, tokens, endpoints }
}
