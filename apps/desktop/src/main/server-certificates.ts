/**
 * [INPUT]: 依赖 Electron 证书回调、runtime 的内置 CA 与离线 x509 验证命令。
 * [OUTPUT]: 提供按服务端来源验证的工作台、同来源合并刷新、内置 CA 读取与隔离的宿主请求。
 * [POS]: 桌面证书边界；工作台逐请求确认来源，宿主按来源隔离网络池，其他连接保留系统验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { session, type Certificate, type Session, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { CodedError, ErrorCode } from '@monkeyai/protocol'
import { desktopPlatform } from '../platform'
import { runtimeBin } from './runtime-bin'
import { runtimeSpawnEnv } from './runtime-env'

const CERT_AUTHORITY_INVALID = -202
const CERT_COMMON_NAME_INVALID = -200
const CERTIFICATE_TIMEOUT_MS = 5_000
let certificates: Promise<string> | undefined
const configured = new WeakMap<Session, string>()
const serverSessions = new Map<string, Session>()

function command(name: string, input?: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(runtimeBin(), [name], { ...runtimeSpawnEnv(), windowsHide: true, timeout: CERTIFICATE_TIMEOUT_MS, maxBuffer: 256 * 1024, encoding: 'utf8' }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin?.on('error', () => {})
    child.stdin?.end(input === undefined ? undefined : JSON.stringify(input))
  })
}

/** 同一份 CA 嵌入 runtime；设计进程从宿主读取，安装包无需维护第二份证书。 */
export function readBuiltinCertificates(): Promise<string> {
  return certificates ??= command('certificates').then(pem => {
    if (!new X509Certificate(pem).ca) throw new Error('Invalid bundled CA certificate')
    return pem
  }).catch(error => { certificates = undefined; throw error })
}

function verify(hostname: string, leaf: Certificate): Promise<string> {
  const chain: string[] = []
  const seen = new Set<string>()
  let certificate: Certificate | undefined = leaf
  while (certificate && !seen.has(certificate.data)) {
    if (chain.length >= 16) return Promise.reject(new Error('Certificate chain is too long'))
    seen.add(certificate.data)
    chain.push(certificate.data)
    certificate = certificate.issuerCert
  }
  return command('verify-certificate', { hostname, certificates: chain })
}

function serverOrigin(value?: string): URL | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url : undefined
  } catch { return undefined }
}

const hostname = (value: string) => value.toLowerCase().replace(/^\[|\]$/g, '')

/** 仅用于不可变的宿主网络分区；调用方逐次核对完整来源，不向页面安装此缓存策略。 */
function setupServerCertificates(target: Session, serverUrl: string): void {
  const origin = serverOrigin(serverUrl)
  const key = origin?.origin ?? ''
  if (configured.get(target) === key) return
  if (configured.has(target)) throw new Error('Server certificate scope is immutable')
  configured.set(target, key)
  if (!origin) { target.setCertificateVerifyProc(null); return }
  target.setCertificateVerifyProc((request, callback) => {
    // 默认校验成功、证书吊销或其它错误均保留 Chromium 的判断。
    if (hostname(request.hostname) !== hostname(origin.hostname) || (request.errorCode !== CERT_AUTHORITY_INVALID && request.errorCode !== CERT_COMMON_NAME_INVALID)) { callback(-3); return }
    void verify(request.hostname, request.certificate).then(() => callback(configured.get(target) === key ? 0 : -3), () => callback(-3))
  })
}

/** 首次绑定和来源变化时回收连接；同来源通知共用刷新结果，不中断在途请求。 */
export function setupWorkbenchCertificates(contents: WebContents, serverUrl: () => string | undefined): () => Promise<void> {
  let scope = serverOrigin(serverUrl())?.origin
  let generation = 0
  let refresh: { origin: string | undefined; promise: Promise<void> } | undefined
  contents.on('certificate-error', (event, address, error, certificate, callback) => {
    const requested = serverOrigin(address.replace(/^wss:/, 'https:'))
    const selected = serverOrigin(serverUrl())?.origin
    event.preventDefault()
    if (!scope || requested?.origin !== scope || selected !== scope || !['net::ERR_CERT_AUTHORITY_INVALID', 'net::ERR_CERT_COMMON_NAME_INVALID'].includes(error)) { callback(false); return }
    const expected = generation
    void verify(requested.hostname, certificate).then(
      () => callback(!contents.isDestroyed() && generation === expected && serverOrigin(serverUrl())?.origin === scope),
      () => callback(false),
    )
  })
  return async () => {
    const next = serverOrigin(serverUrl())?.origin
    if (refresh && refresh.origin === next) return refresh.promise
    const expected = ++generation
    scope = undefined
    const promise = contents.session.closeAllConnections().then(() => {
      if (!contents.isDestroyed() && generation === expected && serverOrigin(serverUrl())?.origin === next) scope = next
    }).catch(error => {
      if (generation === expected) refresh = undefined
      throw error
    })
    refresh = { origin: next, promise }
    return promise
  }
}

function requestSession(input: string, serverUrl?: string): Session {
  const origin = serverOrigin(serverUrl)
  const requested = serverOrigin(input)
  if (origin && requested?.origin === origin.origin) {
    let isolated = serverSessions.get(origin.origin)
    if (!isolated) {
      const key = createHash('sha256').update(origin.origin).digest('hex')
      isolated = session.fromPartition(`monkeyai-server-${key}`, { cache: false })
      setupServerCertificates(isolated, origin.href)
      serverSessions.set(origin.origin, isolated)
    }
    return isolated
  }
  // 页面可能已允许过同一服务端的连接；原生非服务器请求不复用页面连接池。
  return session.fromPartition('monkeyai-system-network', { cache: false })
}

/** 服务器来自账号或登录输入；跳转每一跳重新选择网络池，不传递 CA 信任。 */
export async function fetchWithServerCertificate(input: string | Request, init?: RequestInit, serverUrl?: string): Promise<Response> {
  let request = new Request(input, init)
  try {
    for (let redirects = 0; ; redirects++) {
      const follow = request.redirect === 'follow'
      const response = await desktopPlatform().fetch(request, follow ? { redirect: 'manual' } : undefined, requestSession(request.url, serverUrl))
      if (!follow || ![301, 302, 303, 307, 308].includes(response.status) || !response.headers.has('location')) {
        if (redirects) {
          const result = new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers })
          Object.defineProperties(result, { url: { value: response.url }, redirected: { value: true } })
          return result
        }
        return response
      }
      await response.body?.cancel()
      if (redirects >= 20) throw new TypeError('Too many redirects')
      const next = new URL(response.headers.get('location')!, request.url)
      if (!['http:', 'https:'].includes(next.protocol) || next.username || next.password) throw new TypeError('Invalid redirect URL')
      const get = response.status === 303 && request.method !== 'HEAD' || [301, 302].includes(response.status) && request.method === 'POST'
      if (request.body && !get) throw new TypeError('Cannot redirect a streaming request body')
      const headers = new Headers(request.headers)
      if (get) for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) headers.delete(name)
      if (next.origin !== new URL(request.url).origin) for (const name of ['authorization', 'proxy-authorization', 'cookie', 'x-api-key']) headers.delete(name)
      request = new Request(next, { method: get ? 'GET' : request.method, headers, signal: request.signal, credentials: 'omit', redirect: 'follow', cache: request.cache })
    }
  } catch (error) {
    if (error instanceof Error && /^net::ERR_CERT_[A-Z_]+\b/.test(error.message)) throw new CodedError(ErrorCode.certificateUntrusted)
    throw error
  }
}
