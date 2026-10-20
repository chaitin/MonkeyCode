/**
 * [INPUT]: 依赖完整设备文件引用与宿主确认的设备代理基址。
 * [OUTPUT]: 校验文件链接、用途和作用域，将签发链接统一为代理文件地址。
 * [POS]: 客户端文件访问契约；filesOrigin 仅校验签发链接，实际地址只来自设备代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceFileKey, deviceKey, parseDeviceFileRef, type DeviceFileRef, type DeviceIdentity } from './devices.ts'
import { ErrorCode } from './errors.ts'
import type { RuntimeEndpoint } from './runtime-endpoint.ts'

export type FilePurpose = 'resource' | 'download'
export interface DeviceFileLink {
  fileRef: DeviceFileRef
  url: string
  expires_at: string
  /** 从请求起点计时并扣除往返耗时，不依赖控制端墙钟。 */
  expires_in: number
}
export interface FileLinkSupport {
  version: 1
  maxTtlSeconds: number
  purposes: FilePurpose[]
  scope: 'file'
}
export interface FileLinkRequest { fileRef: DeviceFileRef; purpose?: FilePurpose }

/** grant 仍由中转验签；签发链接仅提取凭据，不能成为携带 ticket 的请求目的地。 */
export function checkedDeviceFileLink(value: unknown, target: DeviceIdentity, endpoint: Pick<RuntimeEndpoint, 'httpBase' | 'filesOrigin'>, purpose: FilePurpose, expected?: DeviceFileRef): DeviceFileLink {
  if (!value || typeof value !== 'object') throw new Error(ErrorCode.invalidFileLink)
  const row = value as DeviceFileLink, ref = parseDeviceFileRef(row.fileRef)
  if (deviceKey(ref) !== deviceKey(target) || expected && deviceFileKey(ref) !== deviceFileKey(expected) || !Number.isSafeInteger(row.expires_in) || row.expires_in < 1 || row.expires_in > 300 || typeof row.expires_at !== 'string' || !Number.isFinite(Date.parse(row.expires_at)) || typeof row.url !== 'string' || row.url.length > 32 * 1024) throw new Error(ErrorCode.invalidFileLink)
  let address: URL, base: URL
  try { address = new URL(row.url); base = new URL(endpoint.httpBase) } catch { throw new Error(ErrorCode.invalidFileLink) }
  const proxyPath = `/api/v1/endpoints/${target.machineId}/proxy/`
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !base.pathname.endsWith(proxyPath) || address.username || address.password || address.search || address.hash) throw new Error(ErrorCode.invalidFileLink)
  let prefix = base.pathname + 'files/'
  if (address.origin !== base.origin || !address.pathname.startsWith(prefix)) {
    let legacy: URL
    try { legacy = new URL(endpoint.filesOrigin ?? '') } catch { throw new Error(ErrorCode.invalidFileLink) }
    prefix = `/endpoints/${target.machineId}/files/`
    if (legacy.protocol !== base.protocol || legacy.username || legacy.password || legacy.search || legacy.hash || !['', '/'].includes(legacy.pathname) || address.origin !== legacy.origin || !address.pathname.startsWith(prefix)) throw new Error(ErrorCode.invalidFileLink)
  }
  const [grant, ...parts] = address.pathname.slice(prefix.length).split('/')
  const token = grant?.split('.')
  if (!token || token.length !== 3 || token[0] !== 'fg1' || grant.length > 12 * 1024 || !/^[A-Za-z0-9_-]+$/.test(token[1]) || !/^[A-Za-z0-9_-]{86}$/.test(token[2])) throw new Error(ErrorCode.invalidFileLink)
  let path: string, claims: Record<string, unknown>
  try {
    const decoded = parts.map(part => decodeURIComponent(part))
    if (decoded.some(part => !part || part === '.' || part === '..' || /[\/\\\u0000-\u001f\u007f]/.test(part))) throw new Error(ErrorCode.invalidFileLink)
    path = decoded.join('/')
    const encoded = token[1].replaceAll('-', '+').replaceAll('_', '/')
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
    if (bytes.byteLength > 8 * 1024) throw new Error(ErrorCode.invalidFileLink)
    claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>
  } catch { throw new Error(ErrorCode.invalidFileLink) }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) throw new Error(ErrorCode.invalidFileLink)
  const auth = claims.authorization as Record<string, unknown> | undefined
  if (!auth || claims.type !== 'monkeyai.file-grant.v1' || claims.version !== 1 || claims.purpose !== purpose || claims.session_id !== ref.sessionId || claims.path !== ref.path || path !== ref.path || auth.server_id !== ref.serverId || auth.owner_user_id !== ref.userId || auth.machine_id !== ref.machineId) throw new Error(ErrorCode.invalidFileLink)
  const url = new URL(`files/${grant}/${path.split('/').map(encodeURIComponent).join('/')}`, base).href
  return { fileRef: ref, url, expires_at: row.expires_at, expires_in: row.expires_in }
}
