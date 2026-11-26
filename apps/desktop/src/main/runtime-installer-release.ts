/**
 * [INPUT]: 依赖宿主注入的 fetch、可信发行公钥、公开账号目标和 Node crypto。
 * [OUTPUT]: 按 runtime 的签名清单契约核验 Linux x64/arm64 发行。用 HEAD 或单字节范围请求确认产物，添加设备时再绑定安装目标。
 * [POS]: 安装入口的纯协议边界；不读取 OAuth，不执行命令，不信任 renderer 提供的 URL。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPublicKey, verify } from 'node:crypto'
import type { RuntimeInstallArch, RuntimeInstallOffer, RuntimeInstallReason } from '@monkeyai/host-bridge'
import type { DesktopPlatform } from '../platform'

export interface RuntimeDistribution { base: string; keys: Record<string, string> }
export interface InstallTarget { server: string; serverId: string; userId: string }
type Fetch = DesktopPlatform['fetch']
type RuntimeRelease = Pick<RuntimeInstallOffer, 'arch' | 'version' | 'url' | 'sha256' | 'size'>
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const MAX_DOCUMENT = 96 * 1024
export const runtimeInstallerFilename = (version: string, arch: RuntimeInstallArch = 'x64'): string => `monkeyai-runtime-${version}-linux-${arch}`

export class RuntimeInstallError extends Error {
  constructor(readonly reason: RuntimeInstallReason) { super(reason) }
}
const invalid = (): never => { throw new RuntimeInstallError('invalid_release') }

export function runtimeInstallArch(value: unknown = 'x64'): RuntimeInstallArch {
  if (value !== 'x64' && value !== 'arm64') return invalid()
  return value
}

export async function readInstallDocument(url: string, fetch: Fetch): Promise<unknown> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'error', cache: 'no-store', credentials: 'omit', headers: { Accept: 'application/json' } })
    if (!response.ok) { await response.body?.cancel(); throw new RuntimeInstallError(response.status === 404 ? 'not_published' : 'network_error') }
    if (!response.body || Number(response.headers.get('content-length') ?? 0) > MAX_DOCUMENT) { await response.body?.cancel(); return invalid() }
    const reader = response.body.getReader(), chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_DOCUMENT) { await reader.cancel(); return invalid() }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch (error) {
    if (error instanceof RuntimeInstallError) throw error
    throw new RuntimeInstallError('network_error')
  } finally { clearTimeout(timeout) }
}

function object(value: unknown, fields?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  if (fields && Object.keys(value).some(key => !fields.includes(key))) return invalid()
  return value as Record<string, unknown>
}

function bytes(value: unknown, max: number): Buffer {
  if (typeof value !== 'string' || value.length > max * 2) return invalid()
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length > max || decoded.toString('base64') !== value) return invalid()
  return decoded
}

// --- 校验有时区的发行时间。保留纳秒，避免在过期和时钟偏差边界提前取整。 ---
function releaseTime(value: unknown): bigint {
  if (typeof value !== 'string') return invalid()
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!parts) return invalid()
  const [, clock, fraction = '', zone] = parts
  const local = new Date(clock + 'Z'), instant = Date.parse(clock + zone)
  if (!Number.isFinite(instant) || !Number.isFinite(+local) || local.toISOString().slice(0, 19) !== clock) return invalid()
  return BigInt(instant) * 1_000_000n + BigInt(fraction.slice(0, 9).padEnd(9, '0'))
}

export function verifyRuntimeRelease(raw: unknown, config: RuntimeDistribution, arch: RuntimeInstallArch, now = Date.now()): RuntimeRelease {
  runtimeInstallArch(arch)
  const envelope = object(raw, ['keyId', 'payload', 'signature'])
  if (typeof envelope.keyId !== 'string' || !Object.hasOwn(config.keys, envelope.keyId)) return invalid()
  const payload = bytes(envelope.payload, 64 * 1024), signature = bytes(envelope.signature, 64)
  const publicKey = createPublicKey(config.keys[envelope.keyId]!)
  if (publicKey.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, payload, publicKey, signature)) return invalid()
  const manifest = object(JSON.parse(payload.toString('utf8')) as unknown, ['schema', 'version', 'runtimeRevision', 'engineRevision', 'createdAt', 'expiresAt', 'artifacts'])
  if (manifest.schema !== 1 || typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) return invalid()
  if (typeof manifest.runtimeRevision !== 'string' || !manifest.runtimeRevision || typeof manifest.engineRevision !== 'string' || !manifest.engineRevision) return invalid()
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== 1) return invalid()
  const artifact = object(manifest.artifacts[0], ['os', 'arch', 'path', 'size', 'sha256'])
  const created = releaseTime(manifest.createdAt), expires = releaseTime(manifest.expiresAt)
  const nowNs = BigInt(now) * 1_000_000n, second = 1_000_000_000n
  if (expires <= created || expires - created > 180n * 86400n * second || created > nowNs + 300n * second) return invalid()
  if (expires <= nowNs) throw new RuntimeInstallError('release_expired')
  if (artifact.os !== 'linux' || artifact.arch !== arch || artifact.path !== `linux/${arch}/${runtimeInstallerFilename(manifest.version, arch)}` || typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.size) || (artifact.size as number) < 1 || (artifact.size as number) > 1024 ** 3) return invalid()
  const base = new URL(config.base), url = new URL(artifact.path as string, base)
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !base.pathname.endsWith('/') || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return invalid()
  return { arch, version: manifest.version, url: url.href, sha256: artifact.sha256, size: artifact.size as number }
}

export function installOffer(release: RuntimeRelease, target: InstallTarget): RuntimeInstallOffer {
  if (!uuid.test(target.serverId) || !uuid.test(target.userId)) return invalid()
  const server = new URL(target.server)
  if (!['https:', 'http:'].includes(server.protocol) || server.username || server.password || server.search || server.hash) return invalid()
  const result = { available: true as const, ...release, ...target }
  return { ...result, command: installationCommand(result) }
}

const quote = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'"

function installationPlatformCheck(arch: RuntimeInstallArch): string {
  const machine = runtimeInstallArch(arch) === 'arm64' ? 'aarch64' : 'x86_64'
  return `  [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = ${machine} ] || { echo "Linux ${arch} is required" >&2; exit 1; }`
}

function installationSetup(offer: Pick<RuntimeInstallOffer, 'server' | 'serverId' | 'userId'>, executable: string): string[] {
  const setup = `setup --server ${quote(offer.server)} --server-id ${quote(offer.serverId)} --user ${quote(offer.userId)}`
  return [
    '  if [ "$(id -u)" -eq 0 ]; then',
    `    ${executable} ${setup}`,
    '  else',
    `    sudo -- ${executable} ${setup}`,
    '  fi',
  ]
}

export function installationCommand(offer: Omit<RuntimeInstallOffer, 'command'>): string {
  return [
    '(', '  set -eu',
    installationPlatformCheck(offer.arch),
    '  command -v curl >/dev/null && command -v sha256sum >/dev/null',
    '  runtime_install_dir="$(mktemp -d)"',
    '  trap \'rm -rf "$runtime_install_dir"\' EXIT',
    `  curl --fail --silent --show-error --retry 2 --connect-timeout 15 --max-time 300 --max-filesize ${offer.size} --output "$runtime_install_dir/monkeyai-runtime" ${quote(offer.url)}`,
    `  printf '%s  %s\\n' ${quote(offer.sha256)} "$runtime_install_dir/monkeyai-runtime" | sha256sum --check --status`,
    '  chmod 700 "$runtime_install_dir/monkeyai-runtime"',
    ...installationSetup(offer, '"$runtime_install_dir/monkeyai-runtime"'), ')',
  ].join('\n')
}

export function localInstallationCommand(offer: Pick<RuntimeInstallOffer, 'sha256' | 'server' | 'serverId' | 'userId' | 'arch'>, filename: string): string {
  if (!filename || filename === '.' || filename === '..' || filename.includes('/') || filename.includes('\0')) return invalid()
  const executable = quote('./' + filename)
  return [
    '(',
    installationPlatformCheck(offer.arch),
    `  runtime_installer_checksum="$(sha256sum < ${executable})" &&`,
    `  [ "\${runtime_installer_checksum%% *}" = ${quote(offer.sha256)} ] &&`,
    `  chmod 700 ${executable} &&`,
    ...installationSetup(offer, executable),
    ')',
  ].join('\n')
}

export async function loadRuntimeRelease(config: RuntimeDistribution, fetch: Fetch, arch: RuntimeInstallArch): Promise<RuntimeRelease> {
  runtimeInstallArch(arch)
  if (!config.base) throw new RuntimeInstallError('download_not_configured')
  if (!Object.keys(config.keys).length) throw new RuntimeInstallError('signing_not_configured')
  const raw = await readInstallDocument(new URL(`linux/${arch}/latest.json`, config.base).href, fetch)
  let offer: RuntimeRelease
  try { offer = verifyRuntimeRelease(raw, config, arch) } catch (error) {
    if (error instanceof RuntimeInstallError) throw error
    return invalid()
  }
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const options: RequestInit = { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal }
    let response = await fetch(offer.url, { ...options, method: 'HEAD' })
    await response.body?.cancel()
    const rangeRequested = response.status === 405 || response.status === 501
    if (rangeRequested) {
      response = await fetch(offer.url, { ...options, method: 'GET', headers: { Range: 'bytes=0-0' } })
      await response.body?.cancel()
    }
    if (!response.ok) throw new RuntimeInstallError(response.status === 404 ? 'not_published' : 'network_error')
    const size = response.headers.get('content-length')
    const partial = rangeRequested && response.status === 206
    if (partial) {
      const range = /^bytes 0-0\/(\d+)$/i.exec(response.headers.get('content-range') ?? '')
      if (!range || Number(range[1]) !== offer.size) return invalid()
    } else if (response.status !== 200) return invalid()
    if (size !== null && (!/^\d+$/.test(size) || Number(size) !== (partial ? 1 : offer.size))) return invalid()
    return offer
  } catch (error) {
    if (error instanceof RuntimeInstallError) throw error
    throw new RuntimeInstallError('network_error')
  } finally { clearTimeout(timeout) }
}

export function validateInstallServer(raw: unknown, target: InstallTarget): void {
  const value = object(raw), runtime = object(value.monkeyai_runtime), features = object(runtime.features)
  if (typeof value.issuer !== 'string' || value.issuer.replace(/\/$/, '') !== target.server.replace(/\/$/, '') || runtime.server_id !== target.serverId || features.device_grant !== true || features.runtime_relay !== true || !Array.isArray(value.grant_types_supported) || !value.grant_types_supported.includes('urn:ietf:params:oauth:grant-type:device_code') || typeof value.device_authorization_endpoint !== 'string' || new URL(value.device_authorization_endpoint).origin !== new URL(target.server).origin) throw new RuntimeInstallError('server_unsupported')
}
