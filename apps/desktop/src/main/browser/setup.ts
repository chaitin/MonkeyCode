/**
 * [INPUT]: 依赖浏览器桥接、账号、网站权限、能力服务与可信 IPC。
 * [OUTPUT]: 按宿主能力启用浏览器控制并同步辅助进程恢复状态；AppImage 把扩展复制到用户数据目录并展示稳定路径，失败只记日志并回退；部分浏览器登记失败时随状态回传警告，复核当前账号后重置网站权限，跨 Electron 版本等待路径复制完成；退出时仅关闭已启用的检索服务，并释放桥接与控制服务。
 * [POS]: 浏览器服务装配边界；停用不启动本机桥接或 MCP 服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { app, clipboard, dialog, shell } from 'electron'
import { BROWSER_ID, type BrowserHostDescriptor, type BrowserHostStatus, type BrowserHostWarning, type BrowserScope } from '@monkeyai/protocol/browser'
import { currentAccount, isLoggedIn, profileDir } from '../accounts'
import { handle, integer, liveWindows, none, record, text, trustedWindow } from '../ipc'
import { writeLog } from '../logging'
import { resourcesDir } from '../paths'
import { onPrefsChanged, readPrefs } from '../prefs'
import { appImageExtensionDirectory, publishAppImageExtension } from './appimage-extension'
import { exportHarmonyExtension, HarmonyBrowserBridge, HARMONY_BRIDGE_DIR, HUAWEI_EXTENSION_ROOT, isPrivateExtensionPath, isPublicExtensionPath, publishHarmonyExtension, readHarmonyExtensionLocation, writeHarmonyExtensionLocation } from './harmony-bridge'
import { activatePersistedAccess, persistFileAccess } from '../ohos-file-access'
import { NativeBrowserBridge } from './native-bridge'
import { BrowserService } from './service'
import { BrowserResearch } from './research'
import { EmbeddedBrowser } from './embedded'
import { forgetBrowserPermissions } from './permissions'
import { BrowserOperationStore } from './operations'
import { browserExtensionId, browserHostRegistered, hasBrowserHostRegistration, registerBrowserHost, unregisterBrowserHost, type NativeRegistrationOptions } from './native-registration'

let service: BrowserService | null = null
/** 上次登记时写不进去的浏览器；其余浏览器照常可用。 */
let registrationWarnings: BrowserHostWarning[] = []
let bridge: NativeBrowserBridge | HarmonyBrowserBridge | null = null
let ready: Promise<void> | null = null
let capabilityChanged: () => void = () => {}
const stores = new Map<string, BrowserOperationStore>()

/** 浏览器服务；能力提供方按它生成清单、处理会话访问 */
export function browserService(): BrowserService | null { return service }
/** 描述符（地址或 bearer）变了：能力要按新清单重新注册 */
export function setBrowserCapabilityListener(listener: () => void): void { capabilityChanged = listener }
export async function activateBrowserRuntime(accountId: string): Promise<BrowserHostDescriptor | undefined> {
  if (!service || !ready) return undefined
  try { await ready; return service.activateRuntime(accountId) } catch { return undefined }
}
export function closeBrowserRuntime(): void { service?.runtimeClosed() }
/** 移除账号时收掉它的浏览器控制状态；deleteData 为真时连 profile 下的 browser/ 目录（操作记录、产物、上传副本）一起删 */
export function removeBrowserAccount(accountId: string, deleteData = true): void {
  if (currentAccount()?.id === accountId) service?.runtimeClosed()
  stores.get(accountId)?.retire()
  stores.delete(accountId)
  if (deleteData) rmSync(join(profileDir(accountId), 'browser'), { recursive: true, force: true })
}

export function setupBrowserControl(enabled = true): void {
  if (!enabled) {
    handle('browser-control:status', none, () => ({ available: false, instance: '', stateVersion: 0, connections: [], extensionId: '', registered: false, reason: 'host_unavailable' }))
    return
  }
  const platformName = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform
  const executable = app.isPackaged ? join(resourcesDir, 'bin', process.platform === 'win32' ? 'monkeyai-browser-host.exe' : 'monkeyai-browser-host') : join(resourcesDir, 'bin', `${platformName}-${process.arch}`, process.platform === 'win32' ? 'monkeyai-browser-host-dev.exe' : 'monkeyai-browser-host-dev')
  // Desktop keeps the extension inside the signed bundle. Harmony cannot load that
  // bundle, and a copy in this app's files directory must be reauthorized on every
  // browser start. The user picks an ordinary folder; we copy the extension there.
  const ohos = (process.platform as string) === 'ohos'
  const extensionSource = app.isPackaged ? join(resourcesDir, 'browser-extension') : resolve(__dirname, '../../../browser-extension/dist-dev')
  let exportedDirectory = ''
  if (ohos) {
    const saved = readHarmonyExtensionLocation(app.getPath('userData'))
    if (saved && isPublicExtensionPath(saved, app.getPath('userData')) && existsSync(saved)) {
      exportedDirectory = saved
      try {
        activatePersistedAccess([saved])
        publishHarmonyExtension(extensionSource, saved, app.getVersion())
      } catch { /* 目录暂时写不了时仍显示上次的路径 */ }
    }
  }
  let extensionDirectory = ohos ? exportedDirectory : extensionSource
  // AppImage 把资源挂在 /tmp 的随机目录里，退出就卸载，浏览器下次找不到这条路径。
  // 复制到 userData 后路径固定，界面展示的也是这条稳定路径。
  if (!ohos && app.isPackaged && process.env.APPIMAGE) {
    const target = appImageExtensionDirectory(app.getPath('userData'))
    try {
      publishAppImageExtension(extensionSource, target, app.getVersion())
      extensionDirectory = target
    } catch (error) {
      writeLog('warn', 'main', `AppImage 扩展复制失败，继续使用挂载点内的路径：${String(error)}`)
    }
  }
  const registration: NativeRegistrationOptions = { platform: process.platform, homeDir: homedir(), userData: app.getPath('userData'), executable, extensionDirectory: extensionSource, version: app.getVersion(), appImage: Boolean(process.env.APPIMAGE), configHome: process.env.XDG_CONFIG_HOME, development: !app.isPackaged }
  let extensionOrigin = ''
  try { extensionOrigin = `chrome-extension://${browserExtensionId(extensionSource)}/` } catch { /* 下面按缺扩展处理 */ }
  bridge = ohos ? new HarmonyBrowserBridge(HARMONY_BRIDGE_DIR, extensionOrigin) : new NativeBrowserBridge(executable)
  let currentService!: BrowserService
  const research = ohos ? undefined : new BrowserResearch(undefined, (scope, tabId, tool, signal, run) => currentService.withBuiltinPage(scope, tabId, tool, signal, run))
  service = new BrowserService(bridge, accountId => {
    let store = stores.get(accountId)
    if (!store) { store = new BrowserOperationStore(join(profileDir(accountId), 'browser')); stores.set(accountId, store) }
    return store
  }, research ? (scope, queries, signal, engine) => research.search(scope, queries, signal, engine) : undefined, research ? (scope, url, signal) => research.open(scope, url, signal) : undefined, ohos ? undefined : new EmbeddedBrowser())
  currentService = service
  const currentBridge = bridge
  ready = service.start()
  void ready.catch(() => {})
  // The extension popup is MonkeyAI's own surface, so it follows the app's language.
  const applyLocale = () => {
    const preferred = readPrefs().locale
    currentService.setLocale(typeof preferred === 'string' && preferred ? preferred : app.getLocale())
  }
  applyLocale()
  onPrefsChanged(applyLocale)
  let bridgeReady = false, reason: string | undefined, statusVersion = 0, registered = ohos ? true : browserHostRegistered(registration)
  const status = (): BrowserHostStatus => {
    let extensionId = ''
    try { extensionId = browserExtensionId(extensionSource) } catch { /* Report the missing extension bundle below. */ }
    return { available: bridgeReady && Boolean(extensionId), builtinAvailable: !ohos && Boolean(currentService.hostDescriptor), instance: currentService.instance, stateVersion: statusVersion, connections: currentService.listConnections(), extensionId, extensionPath: extensionDirectory || undefined, registered, warnings: registrationWarnings.length ? registrationWarnings : undefined, helperVersion: currentBridge.version || undefined, reason: reason ?? (!extensionId ? 'browser_extension_missing' : undefined) }
  }
  const publish = () => {
    statusVersion++
    const state = status()
    for (const owner of liveWindows()) owner.webContents.send('browser-control:state', state)
    // 会话的控制状态由界面经能力的 MCP 服务读取并接收通知；这里只关心清单（地址、bearer）有没有变
    capabilityChanged()
  }

  // Lifecycle events also cover automatic retries; a stale start promise must
  // not overwrite the status after a stop or a later successful restart.
  const start = () => currentBridge.start().catch(() => {})
  service.on('changed', publish)
  service.on('connectionError', value => { reason = String(value); publish() })
  bridge.on('ready', () => { bridgeReady = true; reason = undefined; publish() })
  bridge.on('unavailable', value => { bridgeReady = false; reason = value === 'version_mismatch' ? value : 'native_host_unavailable'; publish() })
  void start()
  if (!ohos && hasBrowserHostRegistration(registration)) {
    try { registrationWarnings = registerBrowserHost(registration); registered = true } catch { /* A failed repair stays visible in Browser settings. */ }
  }
  const scope = (value: unknown): BrowserScope => {
    const input = record(value, 'invalid_browser_scope'), account = currentAccount()
    if (!account || !isLoggedIn(account.id) || input.accountId !== account.id || typeof input.sessionId !== 'string' || !BROWSER_ID.test(input.sessionId)) throw new Error('invalid_browser_scope')
    return { accountId: account.id, sessionId: input.sessionId }
  }
  handle('browser-control:status', none, () => { registered = ohos ? true : browserHostRegistered(registration); return status() })
  handle('browser-control:reset-site-permissions', args => {
    const account = currentAccount(), accountId = text(args[0], 'invalid_browser_scope', 128)
    if (!account || account.id !== accountId || !isLoggedIn(accountId)) throw new Error('invalid_browser_scope')
    return [accountId] as const
  }, (_event, accountId) => forgetBrowserPermissions(accountId))
  handle('browser-control:choose-files', args => [scope(args[0]), text(args[1], 'invalid_browser_tab', 128)] as const, async (event, current, tabId) => {
    const result = await dialog.showOpenDialog(trustedWindow(event), { properties: ['openFile', 'multiSelections'] })
    if (result.canceled) return []
    scope(current)
    return currentService.prepareUploads(current, tabId, result.filePaths)
  })
  handle('browser-control:register', none, async () => {
    if (ohos) {
      if (exportedDirectory && existsSync(exportedDirectory)) {
        try { publishHarmonyExtension(extensionSource, exportedDirectory, app.getVersion()) } catch { /* 目录暂时写不了时仍显示上次的路径 */ }
      }
    } else registrationWarnings = registerBrowserHost(registration)
    registered = true
    await start()
    return status()
  })
  handle('browser-control:unregister', none, async () => {
    await currentBridge.stop()
    bridgeReady = false
    if (ohos) { reason = undefined; registered = true; publish(); return status() }
    try { unregisterBrowserHost(registration); reason = undefined; registrationWarnings = [] }
    finally { registered = browserHostRegistered(registration); publish() }
    return status()
  })
  handle('browser-control:open-extension', none, async () => {
    if (!extensionDirectory || !existsSync(join(extensionDirectory, 'manifest.json'))) throw new Error(ohos && !extensionDirectory ? 'extension_not_exported' : 'browser_extension_missing')
    const error = await shell.openPath(extensionDirectory)
    if (error) throw new Error('browser_extension_open_failed')
  })
  // Desktop pastes this path into the browser picker. Harmony copies the extension
  // into a folder the user chose, then loads that same folder.
  handle('browser-control:copy-extension-path', none, async () => {
    if (!extensionDirectory || !existsSync(join(extensionDirectory, 'manifest.json'))) throw new Error(ohos && !extensionDirectory ? 'extension_not_exported' : 'browser_extension_missing')
    // Electron 44 返回 Promise，Win7 的 Electron 22 则同步写入。
    await Promise.resolve(clipboard.writeText(extensionDirectory))
    return extensionDirectory
  })
  handle('browser-control:export-extension', args => {
    const browser = args.length === 0 || args[0] == null || args[0] === '' ? 'haitai' : text(args[0], 'invalid_browser', 16)
    if (browser !== 'haitai' && browser !== 'huawei') throw new Error('invalid_browser')
    return [browser] as const
  }, async (event, browser) => {
    if (!ohos) throw new Error('unsupported_capability')
    const defaultPath = browser === 'huawei' ? HUAWEI_EXTENSION_ROOT : '/storage/Users/currentUser/Download'
    const picked = await dialog.showOpenDialog(trustedWindow(event), { defaultPath, properties: ['openDirectory', 'createDirectory'] })
    if (picked.canceled || !picked.filePaths[0]) return { path: '', remembered: false }
    const target = picked.filePaths[0]
    if (isPrivateExtensionPath(target, app.getPath('userData'))) throw new Error('extension_directory_app_data')
    const remembered = isPublicExtensionPath(target, app.getPath('userData'))
    persistFileAccess([target])
    exportHarmonyExtension(extensionSource, target, app.getVersion(), browser)
    if (remembered) {
      writeHarmonyExtensionLocation(app.getPath('userData'), target)
      exportedDirectory = target
      extensionDirectory = target
    }
    publish()
    return { path: target, remembered }
  })
  handle('browser-control:control', args => {
    const action = text(args[2], 'invalid_browser_action', 32)
    if (!['pause', 'takeOver', 'resume', 'revoke', 'focus', 'resolveUnknown'].includes(action)) throw new Error('invalid_browser_action')
    return [scope(args[0]), text(args[1], 'invalid_browser_tab', 128), action as Parameters<BrowserService['control']>[2], action === 'resolveUnknown' ? text(args[3], 'invalid_operation_id', 128) : undefined, action === 'resolveUnknown' ? integer(args[4], 'invalid_grant_revision', 1) : undefined] as const
  }, (_event, current, tabId, action, operationId, revision) => currentService.control(current, tabId, action, operationId, revision))
  app.on('before-quit', () => { research?.close(); currentService.runtimeClosed(); void currentBridge.stop(); void currentService.close() })
}
