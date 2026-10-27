/**
 * [INPUT]: 依赖扩展清单、本机宿主路径、用户目录和 Windows 注册表命令。
 * [OUTPUT]: 提供扩展标识计算、宿主登记查询和撤销；登记标记通过原子替换保存。
 * [POS]: setup 的系统登记边界；撤销前核对本安装实例保存的清单摘要。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BROWSER_NATIVE_HOST } from '@monkeyai/protocol/browser'

export interface NativeRegistrationOptions { platform: NodeJS.Platform; homeDir: string; userData: string; executable: string; extensionDirectory: string; version: string; appImage?: boolean; configHome?: string; development?: boolean }
const hostName = (options: NativeRegistrationOptions) => BROWSER_NATIVE_HOST + (options.development ? '.development' : '')
const markerPath = (options: NativeRegistrationOptions) => join(options.userData, 'browser-host', options.development ? 'registration-dev.json' : 'registration.json')
const registryKeys = (options: NativeRegistrationOptions) => ['Google\\Chrome', 'Microsoft\\Edge'].map(browser => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${hostName(options)}`)
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function registryValue(key: string, run: typeof execFileSync): string | undefined {
  try { return String(run('reg.exe', ['QUERY', key, '/ve'], { encoding: 'utf8', stdio: 'pipe', windowsHide: true })).match(/REG_SZ\s+([^\r\n]+)/)?.[1].trim() } catch { return undefined }
}
export function browserExtensionId(directory: string): string {
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as { key: string }
  if (typeof manifest.key !== 'string') throw new Error('browser_extension_missing')
  return createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)))
}
export function nativeManifestPaths(options: NativeRegistrationOptions): string[] {
  const filename = hostName(options) + '.json'
  if (options.platform === 'darwin') return ['Google/Chrome', 'Microsoft Edge'].map(browser => join(options.homeDir, 'Library/Application Support', browser, 'NativeMessagingHosts', filename))
  if (options.platform === 'linux') return ['google-chrome', 'microsoft-edge'].map(browser => join(options.configHome ?? join(options.homeDir, '.config'), browser, 'NativeMessagingHosts', filename))
  if (options.platform === 'win32') return [join(options.userData, 'browser-host', filename)]
  throw new Error('browser_platform_unsupported')
}
function helperPath(options: NativeRegistrationOptions): string {
  return options.appImage ? join(options.userData, 'browser-host', 'bin', options.version.replace(/[^a-zA-Z0-9._-]/g, '_'), 'monkeyai-browser-host') : options.executable
}
export function browserHostRegistered(options: NativeRegistrationOptions, run = execFileSync): boolean {
  try {
    const extensionId = browserExtensionId(options.extensionDirectory)
    const paths = nativeManifestPaths(options)
    return paths.every(path => {
      const current = JSON.parse(readFileSync(path, 'utf8')) as { name?: string; path?: string; allowed_origins?: string[] }
      return current.name === hostName(options) && current.path === helperPath(options) && current.allowed_origins?.includes(`chrome-extension://${extensionId}/`) && existsSync(helperPath(options))
    }) && (options.platform !== 'win32' || registryKeys(options).every(key => registryValue(key, run)?.toLowerCase() === paths[0].toLowerCase()))
  } catch { return false }
}
export function registerBrowserHost(options: NativeRegistrationOptions, run = execFileSync): void {
  if (!existsSync(options.executable)) throw new Error('native_host_unavailable')
  const extensionId = browserExtensionId(options.extensionDirectory), executable = helperPath(options)
  if (options.appImage) {
    mkdirSync(dirname(executable), { recursive: true, mode: 0o700 })
    const temp = executable + '.tmp'
    copyFileSync(options.executable, temp); chmodSync(temp, 0o700); renameSync(temp, executable)
  }
  const manifest = { name: hostName(options), description: 'MonkeyAI browser connection', path: executable, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`] }
  const paths = nativeManifestPaths(options)
  for (const path of paths) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const temp = path + '.tmp'
    writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 }); renameSync(temp, path)
  }
  if (options.platform === 'win32') for (const key of registryKeys(options)) run('reg.exe', ['ADD', key, '/ve', '/t', 'REG_SZ', '/d', paths[0], '/f'], { stdio: 'pipe', windowsHide: true })
  const marker = markerPath(options)
  mkdirSync(dirname(marker), { recursive: true, mode: 0o700 })
  const temporary = `${marker}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ name: hostName(options), paths, extensionId, digest: digest(manifest) }) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temporary, marker)
  } finally { rmSync(temporary, { force: true }) }
}
export function hasBrowserHostRegistration(options: NativeRegistrationOptions): boolean { return existsSync(markerPath(options)) }

/** Remove only the manifests this installation wrote; another installation may have replaced them. */
export function unregisterBrowserHost(options: NativeRegistrationOptions, run = execFileSync): void {
  const marker = markerPath(options)
  if (!existsSync(marker)) return
  const registration = JSON.parse(readFileSync(marker, 'utf8')) as { name?: string; extensionId?: string; digest?: string }
  if (registration.name !== hostName(options)) throw new Error('native_host_registration_changed')
  for (const path of nativeManifestPaths(options)) {
    if (!existsSync(path)) continue
    const current = JSON.parse(readFileSync(path, 'utf8')) as { name?: string; path?: string; allowed_origins?: string[] }
    const owned = registration.digest ? registration.digest === digest(current) : current.name === hostName(options) && current.path === helperPath(options) && current.allowed_origins?.length === 1 && current.allowed_origins[0] === `chrome-extension://${registration.extensionId}/`
    if (!owned) throw new Error('native_host_registration_changed')
    if (options.platform === 'win32') for (const key of registryKeys(options)) {
      if (registryValue(key, run)?.toLowerCase() === path.toLowerCase()) run('reg.exe', ['DELETE', key, '/f'], { stdio: 'pipe', windowsHide: true })
    }
    rmSync(path)
  }
  rmSync(marker)
}
