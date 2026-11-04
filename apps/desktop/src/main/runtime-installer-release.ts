/**
 * [INPUT]: 依赖宿主注入的 fetch、可信发行公钥、公开账号目标和 Node crypto。
 * [OUTPUT]: 按所选 Linux x64/arm64 核验索引；命令绑定摘要及文件名，检查架构，root 直接执行，其余经 sudo。
 * [POS]: 安装入口的纯协议边界；不读取 OAuth，不执行命令，不信任 renderer 提供的 URL。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPublicKey, verify } from 'node:crypto'
import type { RuntimeInstallArch, RuntimeInstallOffer, RuntimeInstallReason } from '@monkeyai/host-bridge'
import type { DesktopPlatform } from '../platform'

export interface RuntimeDistribution { base: string; keys: Record<string, string> }
export interface InstallTarget { server: string; serverId: string; userId: string }
type Fetch = DesktopPlatform['fetch']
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

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}

function bytes(value: unknown, max: number): Buffer {
  if (typeof value !== 'string' || value.length > max * 2) return invalid()
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length > max || decoded.toString('base64') !== value) return invalid()
  return decoded
}

export function verifyInstallOffer(raw: unknown, config: RuntimeDistribution, target: InstallTarget, now = Date.now(), arch: RuntimeInstallArch = 'x64'): RuntimeInstallOffer {
  runtimeInstallArch(arch)
  if (!uuid.test(target.serverId) || !uuid.test(target.userId)) return invalid()
  const envelope = object(raw)
  if (typeof envelope.keyId !== 'string' || !Object.hasOwn(config.keys, envelope.keyId)) return invalid()
  const payload = bytes(envelope.payload, 64 * 1024), signature = bytes(envelope.signature, 64)
  const publicKey = createPublicKey(config.keys[envelope.keyId]!)
  if (publicKey.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, payload, publicKey, signature)) return invalid()
  const manifest = object(JSON.parse(payload.toString('utf8')) as unknown)
  if (manifest.schema !== 1 || typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) return invalid()
  const created = typeof manifest.createdAt === 'string' ? Date.parse(manifest.createdAt) : NaN
  const expires = typeof manifest.expiresAt === 'string' ? Date.parse(manifest.expiresAt) : NaN
  if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= created || expires - created > 180 * 86400_000 || created > now + 300_000) return invalid()
  if (expires <= now) throw new RuntimeInstallError('release_expired')
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== 1) return invalid()
  const artifact = object(manifest.artifacts[0])
  if (artifact.os !== 'linux' || artifact.arch !== arch || artifact.path !== `linux/${arch}/${runtimeInstallerFilename(manifest.version, arch)}` || typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.size) || (artifact.size as number) < 1 || (artifact.size as number) > 1024 ** 3) return invalid()
  const base = new URL(config.base), url = new URL(artifact.path as string, base)
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !base.pathname.endsWith('/') || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return invalid()
  const server = new URL(target.server)
  if (!['https:', 'http:'].includes(server.protocol) || server.username || server.password || server.search || server.hash) return invalid()
  const result = { available: true as const, arch, version: manifest.version, url: url.href, sha256: artifact.sha256, size: artifact.size as number, ...target }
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

export async function loadInstallOffer(config: RuntimeDistribution, target: InstallTarget, fetch: Fetch, arch: RuntimeInstallArch = 'x64'): Promise<RuntimeInstallOffer> {
  runtimeInstallArch(arch)
  if (!config.base) throw new RuntimeInstallError('download_not_configured')
  if (!Object.keys(config.keys).length) throw new RuntimeInstallError('signing_not_configured')
  const raw = await readInstallDocument(new URL(`linux/${arch}/latest.json`, config.base).href, fetch)
  let offer: RuntimeInstallOffer
  try { offer = verifyInstallOffer(raw, config, target, Date.now(), arch) } catch (error) {
    if (error instanceof RuntimeInstallError) throw error
    return invalid()
  }
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch(offer.url, { method: 'HEAD', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal })
    await response.body?.cancel()
    if (!response.ok) throw new RuntimeInstallError(response.status === 404 ? 'not_published' : 'network_error')
    const size = response.headers.get('content-length')
    if (size !== null && Number(size) !== offer.size) return invalid()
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
