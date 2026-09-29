import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, shell } from 'electron'
import { BROWSER_ID, type BrowserHostDescriptor, type BrowserHostRequest, type BrowserHostStatus, type BrowserScope } from '@monkeyai/protocol/browser'
import { currentAccount, isLoggedIn, profileDir } from '../accounts'
import { handle, integer, none, record, text, trustedWindow } from '../ipc'
import { resourcesDir } from '../paths'
import { onPrefsChanged, readPrefs } from '../prefs'
import { NativeBrowserBridge } from './native-bridge'
import { BrowserService } from './service'
import { BrowserResearch } from './research'
import { BrowserOperationStore } from './operations'
import { browserExtensionId, browserHostRegistered, hasBrowserHostRegistration, registerBrowserHost, unregisterBrowserHost, type NativeRegistrationOptions } from './native-registration'

let service: BrowserService | null = null
let bridge: NativeBrowserBridge | null = null
let ready: Promise<void> | null = null
let notifyRuntime: (sessionId?: string, descriptor?: BrowserHostDescriptor | null) => void = () => {}
const stores = new Map<string, BrowserOperationStore>()

export function setBrowserRuntimeNotifier(notify: typeof notifyRuntime): void { notifyRuntime = notify }
export async function activateBrowserRuntime(accountId: string): Promise<BrowserHostDescriptor | undefined> {
  if (!service || !ready) return undefined
  try { await ready; return service.activateRuntime(accountId) } catch { return undefined }
}
export function closeBrowserRuntime(): void { service?.runtimeClosed() }
export function handleBrowserHostRequest(accountId: string, request: BrowserHostRequest): unknown {
  if (!service || currentAccount()?.id !== accountId) throw new Error('browser_unavailable')
  if (!request || typeof request !== 'object') throw new Error('invalid_browser_request')
  if (request.action === 'reset') return service.resetEngine()
  if (request.action === 'register') { service.register(request.registration); return {} }
  const sessionId = text(request.sessionId, 'invalid_session_id', 128)
  if (!BROWSER_ID.test(sessionId)) throw new Error('invalid_session_id')
  const scope = { accountId, sessionId }
  if (request.action === 'revoke') { service.revokeSession(sessionId, request.remove === true); return {} }
  if (request.action === 'state') return service.state(scope)
  if (request.action === 'operation') return service.operation(scope, text(request.toolCallId, 'invalid_tool_call_id', 128))
  if (request.action === 'artifact') return service.artifact(scope, text(request.artifactId, 'invalid_artifact_id', 128))
  throw new Error('invalid_browser_request')
}
/** 移除账号时收掉它的浏览器控制状态；deleteData 为真时连 profile 下的 browser/ 目录（操作记录、产物、上传副本）一起删 */
export function removeBrowserAccount(accountId: string, deleteData = true): void {
  if (currentAccount()?.id === accountId) service?.runtimeClosed()
  stores.get(accountId)?.retire()
  stores.delete(accountId)
  if (deleteData) rmSync(join(profileDir(accountId), 'browser'), { recursive: true, force: true })
}

export function setupBrowserControl(): void {
  const platformName = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform
  const executable = app.isPackaged ? join(resourcesDir, 'bin', process.platform === 'win32' ? 'monkeyai-browser-host.exe' : 'monkeyai-browser-host') : join(resourcesDir, 'bin', `${platformName}-${process.arch}`, process.platform === 'win32' ? 'monkeyai-browser-host-dev.exe' : 'monkeyai-browser-host-dev')
  // Loaded from inside the signed bundle. Copying it to a writable directory would
  // let anything that can write to the home folder run as this extension ID, so the
  // picker reaches it by pasted path instead.
  const extensionDirectory = app.isPackaged ? join(resourcesDir, 'browser-extension') : resolve(__dirname, '../../../browser-extension/dist-dev')
  const registration: NativeRegistrationOptions = { platform: process.platform, homeDir: homedir(), userData: app.getPath('userData'), executable, extensionDirectory, version: app.getVersion(), appImage: Boolean(process.env.APPIMAGE), configHome: process.env.XDG_CONFIG_HOME, development: !app.isPackaged }
  bridge = new NativeBrowserBridge(executable)
  const research = new BrowserResearch(() => BrowserWindow.getAllWindows().find(owner => !owner.isDestroyed()))
  service = new BrowserService(bridge, accountId => {
    let store = stores.get(accountId)
    if (!store) { store = new BrowserOperationStore(join(profileDir(accountId), 'browser')); stores.set(accountId, store) }
    return store
  }, (scope, queries, signal) => research.search(scope, queries, signal))
  const currentService = service, currentBridge = bridge
  ready = service.start()
  void ready.catch(() => {})
  // The extension popup is MonkeyAI's own surface, so it follows the app's language.
  const applyLocale = () => {
    const preferred = readPrefs().locale
    currentService.setLocale(typeof preferred === 'string' && preferred ? preferred : app.getLocale())
  }
  applyLocale()
  onPrefsChanged(applyLocale)
  let bridgeReady = false, reason: string | undefined, statusVersion = 0, registered = browserHostRegistered(registration)
  const status = (): BrowserHostStatus => {
    let extensionId = ''
    try { extensionId = browserExtensionId(extensionDirectory) } catch { /* Report the missing extension bundle below. */ }
    return { available: bridgeReady && Boolean(extensionId), instance: currentService.instance, stateVersion: statusVersion, connections: currentService.listConnections(), extensionId, extensionPath: extensionDirectory, registered, helperVersion: currentBridge.version || undefined, reason: reason ?? (!extensionId ? 'browser_extension_missing' : undefined) }
  }
  const publish = (sessionId?: string) => {
    statusVersion++
    const state = status()
    for (const owner of BrowserWindow.getAllWindows()) if (!owner.isDestroyed()) owner.webContents.send('browser-control:state', state)
    notifyRuntime(sessionId, currentService.hostDescriptor)
  }
  const start = async () => {
    try { await currentBridge.start(); bridgeReady = true; reason = undefined }
    catch (error) { bridgeReady = false; reason = error instanceof Error && error.message === 'version_mismatch' ? 'version_mismatch' : 'native_host_unavailable' }
    publish()
  }
  service.on('changed', publish)
  service.on('connectionError', value => { reason = String(value); publish() })
  bridge.on('unavailable', () => { bridgeReady = false; reason = 'native_host_unavailable'; publish() })
  void start()
  if (hasBrowserHostRegistration(registration)) {
    try { registerBrowserHost(registration); registered = true } catch { /* A failed repair stays visible in Browser settings. */ }
  }
  const scope = (value: unknown): BrowserScope => {
    const input = record(value, 'invalid_browser_scope'), account = currentAccount()
    if (!account || !isLoggedIn(account.id) || input.accountId !== account.id || typeof input.sessionId !== 'string' || !BROWSER_ID.test(input.sessionId)) throw new Error('invalid_browser_scope')
    return { accountId: account.id, sessionId: input.sessionId }
  }
  handle('browser-control:status', none, () => { registered = browserHostRegistered(registration); return status() })
  handle('browser-control:choose-files', args => [scope(args[0]), text(args[1], 'invalid_browser_tab', 128)] as const, async (event, current, tabId) => {
    const result = await dialog.showOpenDialog(trustedWindow(event), { properties: ['openFile', 'multiSelections'] })
    if (result.canceled) return []
    scope(current)
    return currentService.prepareUploads(current, tabId, result.filePaths)
  })
  handle('browser-control:register', none, async () => { registerBrowserHost(registration); registered = true; await start(); return status() })
  handle('browser-control:unregister', none, async () => {
    await currentBridge.stop()
    bridgeReady = false
    try { unregisterBrowserHost(registration); reason = undefined }
    finally { registered = browserHostRegistered(registration); publish() }
    return status()
  })
  handle('browser-control:open-extension', none, async () => {
    if (!existsSync(join(extensionDirectory, 'manifest.json'))) throw new Error('browser_extension_missing')
    const error = await shell.openPath(extensionDirectory)
    if (error) throw new Error('browser_extension_open_failed')
  })
  // Typing the folder into the picker is the only reliable way through "Load
  // unpacked", so hand the user something they can paste.
  handle('browser-control:copy-extension-path', none, async () => {
    if (!existsSync(join(extensionDirectory, 'manifest.json'))) throw new Error('browser_extension_missing')
    await clipboard.writeText(extensionDirectory)
    return extensionDirectory
  })
  handle('browser-control:control', args => {
    const action = text(args[2], 'invalid_browser_action', 32)
    if (!['pause', 'takeOver', 'resume', 'revoke', 'focus', 'resolveUnknown'].includes(action)) throw new Error('invalid_browser_action')
    return [scope(args[0]), text(args[1], 'invalid_browser_tab', 128), action as Parameters<BrowserService['control']>[2], action === 'resolveUnknown' ? text(args[3], 'invalid_operation_id', 128) : undefined, action === 'resolveUnknown' ? integer(args[4], 'invalid_grant_revision', 1) : undefined] as const
  }, (_event, current, tabId, action, operationId, revision) => currentService.control(current, tabId, action, operationId, revision))
  app.on('before-quit', () => { research.close(); currentService.runtimeClosed(); void currentBridge.stop(); void currentService.close() })
}
