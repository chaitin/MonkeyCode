/**
 * [INPUT]: 依赖扩展清单、本机宿主路径、用户目录和 Windows 注册表命令。
 * [OUTPUT]: 提供扩展标识计算、宿主登记查询与撤销；逐浏览器登记，个别浏览器写不进去时返回警告、全部失败才报错；登记标记通过原子替换保存。
 * [POS]: setup 的系统登记边界；撤销前核对本安装实例保存的清单摘要。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BROWSER_NATIVE_HOST, type BrowserHostWarning } from '@monkeyai/protocol/browser'

export interface NativeRegistrationOptions { platform: NodeJS.Platform; homeDir: string; userData: string; executable: string; extensionDirectory: string; version: string; appImage?: boolean; configHome?: string; development?: boolean }
/** 一个浏览器的登记目标：清单文件，Windows 上再加上指向同一文件的注册表键。 */
interface NativeTarget { browser: string; path: string; key?: string }
const browserNames = ['Google Chrome', 'Microsoft Edge']
const hostName = (options: NativeRegistrationOptions) => BROWSER_NATIVE_HOST + (options.development ? '.development' : '')
const markerPath = (options: NativeRegistrationOptions) => join(options.userData, 'browser-host', options.development ? 'registration-dev.json' : 'registration.json')
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function targets(options: NativeRegistrationOptions): NativeTarget[] {
  const filename = hostName(options) + '.json'
  if (options.platform === 'darwin') return ['Google/Chrome', 'Microsoft Edge'].map((directory, index) => ({ browser: browserNames[index], path: join(options.homeDir, 'Library/Application Support', directory, 'NativeMessagingHosts', filename) }))
  if (options.platform === 'linux') return ['google-chrome', 'microsoft-edge'].map((directory, index) => ({ browser: browserNames[index], path: join(options.configHome ?? join(options.homeDir, '.config'), directory, 'NativeMessagingHosts', filename) }))
  if (options.platform === 'win32') return ['Google\\Chrome', 'Microsoft\\Edge'].map((browser, index) => ({ browser: browserNames[index], path: join(options.userData, 'browser-host', filename), key: `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${hostName(options)}` }))
  throw new Error('browser_platform_unsupported')
}
function registryValue(key: string, run: typeof execFileSync): string | undefined {
  try { return String(run('reg.exe', ['QUERY', key, '/ve'], { encoding: 'utf8', stdio: 'pipe', windowsHide: true })).match(/REG_SZ\s+([^\r\n]+)/)?.[1].trim() } catch { return undefined }
}
export function browserExtensionId(directory: string): string {
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as { key: string }
  if (typeof manifest.key !== 'string') throw new Error('browser_extension_missing')
  return createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)))
}
export function nativeManifestPaths(options: NativeRegistrationOptions): string[] {
  return [...new Set(targets(options).map(target => target.path))]
}
function helperPath(options: NativeRegistrationOptions): string {
  return options.appImage ? join(options.userData, 'browser-host', 'bin', options.version.replace(/[^a-zA-Z0-9._-]/g, '_'), 'monkeyai-browser-host') : options.executable
}
function targetRegistered(target: NativeTarget, options: NativeRegistrationOptions, extensionId: string, run: typeof execFileSync): boolean {
  try {
    const current = JSON.parse(readFileSync(target.path, 'utf8')) as { name?: string; path?: string; allowed_origins?: string[] }
    const matches = current.name === hostName(options) && current.path === helperPath(options) && current.allowed_origins?.includes(`chrome-extension://${extensionId}/`)
    return matches === true && (!target.key || registryValue(target.key, run)?.toLowerCase() === target.path.toLowerCase())
  } catch { return false }
}
/** 只要有一个浏览器登记好了就为真：其余浏览器仍能连接，缺的那个单独提示。 */
export function browserHostRegistered(options: NativeRegistrationOptions, run = execFileSync): boolean {
  try {
    const extensionId = browserExtensionId(options.extensionDirectory)
    return existsSync(helperPath(options)) && targets(options).some(target => targetRegistered(target, options, extensionId, run))
  } catch { return false }
}
/** 逐个浏览器登记，成功的照常可用；全部失败才抛出。返回写不进去的浏览器提示。 */
export function registerBrowserHost(options: NativeRegistrationOptions, run = execFileSync): BrowserHostWarning[] {
  if (!existsSync(options.executable)) throw new Error('native_host_unavailable')
  const extensionId = browserExtensionId(options.extensionDirectory), executable = helperPath(options)
  if (options.appImage) {
    mkdirSync(dirname(executable), { recursive: true, mode: 0o700 })
    const temp = executable + '.tmp'
    copyFileSync(options.executable, temp); chmodSync(temp, 0o700); renameSync(temp, executable)
  }
  const manifest = { name: hostName(options), description: 'MonkeyAI browser connection', path: executable, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`] }
  const warnings: BrowserHostWarning[] = [], paths: string[] = []
  for (const target of targets(options)) {
    try {
      mkdirSync(dirname(target.path), { recursive: true, mode: 0o700 })
      const temp = target.path + '.tmp'
      writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 }); renameSync(temp, target.path)
      if (target.key) run('reg.exe', ['ADD', target.key, '/ve', '/t', 'REG_SZ', '/d', target.path, '/f'], { stdio: 'pipe', windowsHide: true })
      if (!paths.includes(target.path)) paths.push(target.path)
    } catch { warnings.push({ code: 'native_host_registration_failed', browser: target.browser }) }
  }
  if (!paths.length) throw new Error('native_host_registration_failed')
  const marker = markerPath(options)
  mkdirSync(dirname(marker), { recursive: true, mode: 0o700 })
  const temporary = `${marker}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ name: hostName(options), paths, extensionId, digest: digest(manifest) }) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temporary, marker)
  } finally { rmSync(temporary, { force: true }) }
  return warnings
}
export function hasBrowserHostRegistration(options: NativeRegistrationOptions): boolean { return existsSync(markerPath(options)) }

/** Remove only the manifests this installation wrote; another installation may have replaced them. */
export function unregisterBrowserHost(options: NativeRegistrationOptions, run = execFileSync): void {
  const marker = markerPath(options)
  if (!existsSync(marker)) return
  const registration = JSON.parse(readFileSync(marker, 'utf8')) as { name?: string; extensionId?: string; digest?: string }
  if (registration.name !== hostName(options)) throw new Error('native_host_registration_changed')
  for (const target of targets(options)) {
    const present = existsSync(target.path)
    if (present) {
      const current = JSON.parse(readFileSync(target.path, 'utf8')) as { name?: string; path?: string; allowed_origins?: string[] }
      const owned = registration.digest ? registration.digest === digest(current) : current.name === hostName(options) && current.path === helperPath(options) && current.allowed_origins?.length === 1 && current.allowed_origins[0] === `chrome-extension://${registration.extensionId}/`
      if (!owned) throw new Error('native_host_registration_changed')
    }
    if (target.key && registryValue(target.key, run)?.toLowerCase() === target.path.toLowerCase()) run('reg.exe', ['DELETE', target.key, '/f'], { stdio: 'pipe', windowsHide: true })
    if (present) rmSync(target.path)
  }
  rmSync(marker)
}
