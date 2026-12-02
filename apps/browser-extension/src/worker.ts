/**
 * [INPUT]: 依赖 protocol/browser 的桥接协议；依赖 page、downloads 与 Chrome 扩展 API。
 * [OUTPUT]: 注册 Native Messaging、调试器和 popup 事件入口，返回命令结果与控制状态。
 * [POS]: 扩展后台入口；协商能力、保存操作回执，并按 grant 派发页面和下载命令。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BROWSER_ID, BROWSER_NATIVE_HOST, BROWSER_PROTOCOL_VERSION, BROWSER_EXTENSION_TOOL_NAMES, BrowserControlError, BrowserMessageReader, browserCapabilities, browserMessageFrames, browserOrigin, browserToolAccess, parseBrowserTool, type BrowserBridgeMessage, type BrowserBridgeRequest, type BrowserExtensionEvent, type BrowserExtensionGrant, type BrowserListedTab, type BrowserToolName, type BrowserWireResult } from '@monkeyai/protocol/browser'
import { BrowserPageController, type Cdp } from './page'
import { BrowserDownloads } from './downloads'

declare const __MONKEYAI_BROWSER_NATIVE_HOST__: string | undefined
const nativeHostName = typeof __MONKEYAI_BROWSER_NATIVE_HOST__ === 'string' ? __MONKEYAI_BROWSER_NATIVE_HOST__ : BROWSER_NATIVE_HOST
/** 鸿蒙上 connectNative 的参数是应用包名。桌面仍先用已登记的 host 名，失败再试包名。 */
const OHOS_BUNDLE_HOST = 'com.chaitin.monkeyai'
const harmonyBrowser = /OpenHarmony|ArkWeb|HarmonyOS|HTBrowser|haitai|HuaweiBrowser|HUAWEIBROWSER/i.test(navigator.userAgent)
function harmonyBrowserName(): string | undefined {
  const agent = navigator.userAgent
  if (/HuaweiBrowser|HUAWEIBROWSER|hwbrowser/i.test(agent)) return '华为浏览器'
  if (/HTBrowser|haitai/i.test(agent)) return '海泰浏览器'
  return harmonyBrowser ? '系统浏览器' : undefined
}
let hostIndex = 0
function hostCandidates(): string[] {
  if (harmonyBrowser || nativeHostName === OHOS_BUNDLE_HOST) return [OHOS_BUNDLE_HOST]
  return [nativeHostName, OHOS_BUNDLE_HOST]
}

const controllers = new Map<string, BrowserPageController>()
const active = new Map<string, { grantId: string; abort: AbortController }>()
type JournalEntry = { id: string; state: 'pending' | 'complete' | 'unknown'; result?: BrowserWireResult; error?: { code: string; uncertain?: boolean } }
const journal = new Map<string, JournalEntry>()
const reader = new BrowserMessageReader()
const downloads = new BrowserDownloads((grantId, download) => { if (controllers.has(grantId)) event({ kind: 'download', grantId, download }) })
let port: chrome.runtime.Port | null = null
let connected = false
let negotiatedTools = new Set<BrowserToolName>()
// The popup is MonkeyAI's own surface: it follows the desktop's language.
let desktopLocale = ''
let reason = 'desktop_disconnected'
let retry: ReturnType<typeof setTimeout> | undefined
let handshake: ReturnType<typeof setTimeout> | undefined
let retryDelay = 1000
let journalWrites: Promise<void> = Promise.resolve()
const cdp: Cdp = {
  send: async <T>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string) => await chrome.debugger.sendCommand({ tabId, ...(sessionId ? { sessionId } : {}) }, method, params) as T,
  tab: browserTab,
}

async function browserTab(tabId: number): Promise<{ url?: string; title?: string }> {
  const tab = await chrome.tabs.get(tabId)
  if (tab.url) return tab
  // debugger permission already allows target metadata. Only return the selected
  // shared target when activeTab metadata expires after a navigation.
  const target = (await chrome.debugger.getTargets()).find(target => target.tabId === tabId)
  return { url: target?.url, title: target?.title }
}

function send(message: Exclude<BrowserBridgeMessage, { type: 'chunk' }>): void {
  if (!port) return
  try { for (const frame of browserMessageFrames(message, crypto.randomUUID())) port.postMessage(JSON.parse(frame)) }
  catch { disconnect('bridge_write_failed') }
}
function event(event: BrowserExtensionEvent): void { send({ type: 'event', event }) }
function statusChanged(): void { void chrome.runtime.sendMessage({ type: 'browser-control:status' }).catch(() => {}) }
function saveJournal(): Promise<void> {
  while (journal.size > 128) {
    const first = [...journal.values()].find(entry => entry.state !== 'pending')
    if (!first) break
    journal.delete(first.id)
  }
  const records = [...journal.values()]
  const task = journalWrites.catch(() => {}).then(() => chrome.storage.session.set({ browserOperations: records }))
  journalWrites = task
  return task
}
function cancelGrant(grantId: string): void {
  for (const op of active.values()) if (op.grantId === grantId) op.abort.abort()
}
function detach(grantId: string): Promise<void> {
  const controller = controllers.get(grantId)
  if (!controller) return Promise.resolve()
  controller.stop(); cancelGrant(grantId); controllers.delete(grantId)
  void downloads.revoke(grantId).catch(() => {})
  statusChanged()
  return chrome.debugger.detach({ tabId: controller.tabId }).catch(() => {})
}
function pause(grantId: string, why: string): void {
  controllers.get(grantId)?.pause(why === 'outcome_unknown')
  cancelGrant(grantId)
  event({ kind: 'paused', grantId, reason: why })
  statusChanged()
  void chrome.action.setBadgeText({ text: 'Ⅱ' }).catch(() => {})
}
function disconnect(why: string): void {
  if (handshake) clearTimeout(handshake)
  handshake = undefined
  connected = false; reason = why
  negotiatedTools.clear()
  statusChanged()
  const old = port; port = null
  old?.disconnect()
  reader.clear()
  for (const grantId of controllers.keys()) void detach(grantId)
  for (const op of active.values()) op.abort.abort()
  void chrome.action.setBadgeText({ text: '' }).catch(() => {})
  if (!retry) retry = setTimeout(() => { retry = undefined; void connect() }, retryDelay)
  retryDelay = Math.min(retryDelay * 2, 30_000)
}
function validGrant(value: unknown): BrowserExtensionGrant {
  const grant = value as BrowserExtensionGrant
  if (!grant || typeof grant.id !== 'string' || !BROWSER_ID.test(grant.id) || !Number.isSafeInteger(grant.tabId) || grant.tabId < 0 || !Number.isSafeInteger(grant.revision) || grant.revision < 1 || !Number.isFinite(grant.expiresAt) || grant.expiresAt !== 0 && grant.expiresAt <= Date.now()) throw new BrowserControlError('invalid_grant')
  return grant
}
async function handle(request: BrowserBridgeRequest): Promise<BrowserWireResult> {
  if (!connected) throw new BrowserControlError('browser_disconnected')
  if (!request || typeof request !== 'object') throw new BrowserControlError('invalid_bridge_message')
  if (request.kind === 'list') {
    // Enumerated through the debugger targets the extension can already see, so
    // listing needs no extra browsing-history permission.
    const [targets, tabs] = await Promise.all([chrome.debugger.getTargets(), chrome.tabs.query({})])
    const meta = new Map(tabs.map(tab => [tab.id, tab]))
    const listed: BrowserListedTab[] = []
    const after = request.afterTabId ?? -1
    for (const target of targets.sort((a, b) => (a.tabId ?? -1) - (b.tabId ?? -1))) {
      if (target.type !== 'page' || target.tabId === undefined || target.tabId <= after || !target.url) continue
      try { browserOrigin(target.url) } catch { continue }
      if (listed.length === 128) return { data: listed, nextTabId: listed[127]!.tabId }
      const tab = meta.get(target.tabId)
      listed.push({ tabId: target.tabId, url: target.url, title: (target.title ?? '').slice(0, 1024), active: tab?.active === true, windowId: tab?.windowId ?? -1 })
    }
    return { data: listed }
  }
  if (request.kind === 'grant') {
    const grant = validGrant(request.grant)
    if (controllers.has(grant.id) || [...controllers.values()].some(controller => controller.tabId === grant.tabId)) throw new BrowserControlError('tab_in_use')
    const tab = await browserTab(grant.tabId)
    // The web is the boundary: browserOrigin rejects chrome:// and extension pages.
    if (!tab.url) throw new BrowserControlError('origin_not_granted')
    browserOrigin(tab.url)
    await chrome.debugger.attach({ tabId: grant.tabId }, '1.3')
    const controller = new BrowserPageController(cdp, grant)
    controllers.set(grant.id, controller)
    try {
      const page = await controller.initialize()
      statusChanged()
      await chrome.action.setBadgeText({ text: 'ON', tabId: grant.tabId })
      await chrome.action.setBadgeBackgroundColor({ color: '#297956', tabId: grant.tabId })
      return { page }
    } catch (error) { await detach(grant.id); throw error }
  }
  if (request.kind === 'open') {
    const { operationId, url, deadline, grant } = request
    if (typeof operationId !== 'string' || !BROWSER_ID.test(operationId) || typeof url !== 'string' || !Number.isFinite(deadline) || deadline > Date.now() + 31_000 || deadline <= Date.now()) throw new BrowserControlError('invalid_bridge_message')
    if (!negotiatedTools.has('browser_open_tab')) throw new BrowserControlError('unsupported_capability')
    const previous = journal.get(operationId)
    if (previous) {
      if (previous.state !== 'complete') throw new BrowserControlError('outcome_unknown', '', true)
      if (previous.error) throw new BrowserControlError(previous.error.code, '', previous.error.uncertain)
      return previous.result ?? { data: { recovered: true } }
    }
    // The web is the boundary; nothing else is fenced off.
    browserOrigin(url)
    if (!grant) throw new BrowserControlError('invalid_grant')
    const entry: JournalEntry = { id: operationId, state: 'pending' }
    journal.set(operationId, entry)
    try {
      await saveJournal() // The intent has to be durable before a tab exists.
      // Agent-owned tabs stay in the background; CDP can drive them without interrupting the user's current app.
      const created = await chrome.tabs.create({ url, active: false })
      if (created.id === undefined) throw new BrowserControlError('browser_operation_failed', '', true)
      let result: BrowserWireResult
      try {
        result = await handle({ kind: 'grant', grant: { ...grant, tabId: created.id } })
        result.createdTab = { tabId: created.id, grantId: grant.id }
      } catch (error) {
        // Nothing was controlled, so remove the tab and keep the failure certain.
        await detach(grant.id)
        await chrome.tabs.remove(created.id).catch(() => {})
        throw error
      }
      entry.state = 'complete'
      entry.result = { page: result.page, createdTab: result.createdTab, data: { recovered: true } }
      await saveJournal()
      return result
    } catch (error) {
      const failure = error instanceof BrowserControlError ? error : new BrowserControlError('browser_operation_failed')
      entry.state = 'complete'
      entry.error = { code: failure.code, uncertain: false }
      await saveJournal().catch(() => {})
      throw failure
    }
  }
  if (request.kind === 'cancel') { active.get(request.operationId)?.abort.abort(); return {} }
  if (request.kind === 'execute') {
    const { operationId, grantId, revision, deadline } = request
    if (typeof operationId !== 'string' || !BROWSER_ID.test(operationId) || !Number.isFinite(deadline) || deadline > Date.now() + 31_000 || deadline <= Date.now()) throw new BrowserControlError('invalid_bridge_message')
    const previous = journal.get(operationId)
    if (previous) {
      if (previous.state !== 'complete') throw new BrowserControlError('outcome_unknown', '', true)
      if (previous.error) throw new BrowserControlError(previous.error.code, '', previous.error.uncertain)
      return previous.result ?? { data: { recovered: true } }
    }
    const controller = controllers.get(grantId)
    if (!controller) throw new BrowserControlError('tab_not_granted')
    if (request.expiresAt !== undefined) controller.renew(request.expiresAt, revision)
    const { name, args } = parseBrowserTool(request.tool, request.args)
    if (!negotiatedTools.has(name)) throw new BrowserControlError('unsupported_capability')
    if ([...active.values()].some(op => op.grantId === grantId) && !['browser_dialogs', 'browser_handle_dialog'].includes(name)) throw new BrowserControlError('tab_busy')
    const abort = new AbortController()
    active.set(operationId, { grantId, abort })
    const timer = setTimeout(() => abort.abort(), Math.max(1, deadline - Date.now()))
    const entry: JournalEntry = { id: operationId, state: 'pending' }
    journal.set(operationId, entry)
    try {
      await saveJournal() // An acknowledged intent must exist before sending page input.
      let result: BrowserWireResult
      if (['browser_close_tab', 'browser_focus_tab', 'browser_download', 'browser_list_downloads', 'browser_cancel_download'].includes(name)) {
        const page = await controller.prepareCommand(name, revision, deadline, abort.signal)
        if (name === 'browser_download') {
          result = { page, data: await downloads.start(grantId, String(args.url), typeof args.filename === 'string' ? args.filename : undefined, abort.signal) }
        } else if (name === 'browser_list_downloads') {
          result = { page, data: await downloads.list(grantId) }
        } else if (name === 'browser_cancel_download') {
          result = { page, data: await downloads.cancel(grantId, String(args.downloadId)) }
        } else if (name === 'browser_close_tab') {
          controllers.delete(grantId); controller.stop()
          void downloads.revoke(grantId).catch(() => {})
          await chrome.debugger.detach({ tabId: controller.tabId }).catch(() => {})
          await chrome.tabs.remove(controller.tabId)
          result = { page, data: { closed: true } }
        } else {
          const tab = await chrome.tabs.update(controller.tabId, { active: true })
          if (!tab) throw new BrowserControlError('tab_closed')
          await chrome.windows.update(tab.windowId, { focused: true })
          result = { page, data: { focused: true } }
        }
      } else result = await controller.execute(name, args, revision, deadline, abort.signal, request.files)
      entry.state = 'complete'
      // Keep only bounded receipts, not page contents or images, across worker restarts.
      entry.result = { page: result.page, createdTab: result.createdTab, data: { recovered: true, inputDispatched: browserToolAccess(name) === 'interact' } }
      await saveJournal()
      return result
    } catch (error) {
      const failure = error instanceof BrowserControlError ? error : new BrowserControlError('browser_operation_failed', '', true)
      entry.state = failure.uncertain ? 'unknown' : 'complete'
      entry.error = { code: failure.code, uncertain: failure.uncertain }
      await saveJournal().catch(() => {})
      if (failure.uncertain) pause(grantId, 'outcome_unknown')
      throw failure
    } finally { clearTimeout(timer); active.delete(operationId) }
  }
  if (request.kind === 'resume') {
    const grant = validGrant(request.grant), controller = controllers.get(grant.id)
    if (!controller) throw new BrowserControlError('tab_not_granted')
    const page = await controller.resume(grant)
    statusChanged()
    return { page }
  }
  const controller = controllers.get(request.grantId)
  if (!controller) throw new BrowserControlError('tab_not_granted')
  if (request.kind === 'revoke') { await detach(request.grantId); return {} }
  if (request.kind === 'pause') { controller.pause(); cancelGrant(request.grantId); return {} }
  if (request.kind === 'focus') {
    const tab = await chrome.tabs.update(controller.tabId, { active: true })
    if (!tab) throw new BrowserControlError('tab_closed')
    await chrome.windows.update(tab.windowId, { focused: true })
    return {}
  }
  throw new BrowserControlError('unsupported_capability')
}

async function connect(): Promise<void> {
  if (port) return
  try {
    const stored = await chrome.storage.local.get('installationId')
    const installationId = typeof stored.installationId === 'string' ? stored.installationId : crypto.randomUUID()
    await chrome.storage.local.set({ installationId })
    const names = hostCandidates()
    const current = chrome.runtime.connectNative(names[Math.min(hostIndex, names.length - 1)] ?? nativeHostName)
    port = current
    handshake = setTimeout(() => { if (port === current && !connected) disconnect('bridge_handshake_timeout') }, 5000)
    current.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError
      if (port !== current) return
      if (!connected && hostIndex + 1 < names.length) {
        hostIndex++
        port = null
        if (handshake) clearTimeout(handshake)
        handshake = undefined
        reader.clear()
        void connect()
        return
      }
      hostIndex = 0
      disconnect(error?.message ? 'desktop_unavailable' : 'desktop_disconnected')
    })
    current.onMessage.addListener((value: unknown) => {
      if (port !== current) return
      try {
        const message = reader.read(value)
        if (!message) return
        if (message.type === 'welcome') {
          if (message.protocol !== BROWSER_PROTOCOL_VERSION) { disconnect('version_mismatch'); return }
          negotiatedTools = new Set(browserCapabilities(message.tools))
          desktopLocale = typeof message.locale === 'string' ? message.locale.slice(0, 35) : ''
          connected = true; reason = ''; retryDelay = 1000; hostIndex = 0
          if (handshake) clearTimeout(handshake)
          handshake = undefined
          statusChanged()
        } else if (message.type === 'rejected') {
          disconnect(typeof message.reason === 'string' ? message.reason : 'invalid_bridge_message')
        } else if (message.type === 'request') {
          if (typeof message.id !== 'string' || !BROWSER_ID.test(message.id)) throw new BrowserControlError('invalid_bridge_message')
          void handle(message.request).then(result => {
            if (port === current) send({ type: 'response', id: message.id, result })
          }, error => {
            if (port === current) send({ type: 'response', id: message.id, error: { code: error instanceof BrowserControlError ? error.code : 'browser_operation_failed', uncertain: error instanceof BrowserControlError ? error.uncertain : false } })
          })
        }
      } catch { disconnect('invalid_bridge_message') }
    })
    event({ kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, minProtocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_EXTENSION_TOOL_NAMES, installationId, browser: harmonyBrowserName() ?? (navigator.userAgent.includes('Edg/') ? 'Microsoft Edge' : 'Google Chrome'), version: chrome.runtime.getManifest().version })
  } catch {
    if (hostIndex + 1 < hostCandidates().length) { hostIndex++; void connect(); return }
    hostIndex = 0
    disconnect('desktop_unavailable')
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined) return
  const controller = [...controllers.values()].find(item => item.tabId === source.tabId)
  if (!controller) return
  if (method === 'Target.attachedToTarget') {
    const target = params as { sessionId: string; targetInfo: { type: string } }
    if (target.targetInfo?.type === 'iframe') void controller.attachedFrame(target.sessionId).catch(() => controller.frameChanged())
    return
  }
  if (method === 'Target.detachedFromTarget') { controller.detachedFrame((params as { sessionId: string }).sessionId); return }
  if (method === 'Page.javascriptDialogOpening') {
    try {
      controller.openDialog(params as { type: string; message: string; url: string; defaultPrompt?: string }, source.sessionId)
      if (controller.state === 'ready') event({ kind: 'dialog', grantId: controller.id, dialog: controller.currentDialog })
    } catch { pause(controller.id, 'origin_not_granted') }
    return
  }
  if (method === 'Page.javascriptDialogClosed') { controller.closeDialog(); event({ kind: 'dialog', grantId: controller.id }); return }
  if (source.sessionId) {
    if (['Page.frameNavigated', 'Page.navigatedWithinDocument', 'DOM.documentUpdated'].includes(method)) controller.frameChanged()
    return
  }
  if (method === 'DOM.documentUpdated') controller.invalidate()
  else if (method === 'Page.frameNavigated' || method === 'Page.navigatedWithinDocument') {
    const data = params as { frame?: { parentId?: string; url?: string }; frameId?: string; url?: string }
    if (data.frame?.parentId || method === 'Page.navigatedWithinDocument' && data.frameId !== controller.mainFrameId) { controller.frameChanged(); return }
    const wasReady = controller.state === 'ready'
    controller.navigation(data.frame?.url ?? data.url)
    if (!wasReady) return
    if (controller.state !== 'ready') { pause(controller.id, 'origin_not_granted'); return }
    void controller.page().then(page => {
      if (controllers.get(controller.id) === controller && controller.state === 'ready') event({ kind: 'tab', grantId: controller.id, page })
    }, () => { if (controllers.get(controller.id) === controller && controller.state === 'ready') pause(controller.id, 'origin_not_granted') })
  }
})
chrome.debugger.onDetach.addListener((source) => {
  const controller = [...controllers.values()].find(item => item.tabId === source.tabId)
  if (!controller) return
  controller.stop(); cancelGrant(controller.id); controllers.delete(controller.id)
  void downloads.revoke(controller.id).catch(() => {})
  event({ kind: 'tab', grantId: controller.id, reason: 'debugger_detached' })
})
chrome.tabs.onRemoved.addListener(tabId => {
  const controller = [...controllers.values()].find(item => item.tabId === tabId)
  if (controller) { void detach(controller.id); event({ kind: 'tab', grantId: controller.id, reason: 'tab_closed' }) }
})
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return false
  const request = message as { action?: string; grantId?: string }
  const run = async () => {
    if (request.action === 'connect') { if (retry) clearTimeout(retry); retry = undefined; await connect() }
    else if (request.action === 'pause' && request.grantId) pause(request.grantId, 'user_control')
    else if (request.action === 'revoke' && request.grantId) { await detach(request.grantId); event({ kind: 'tab', grantId: request.grantId, reason: 'user_revoked' }) }
    return { connected, reason, locale: desktopLocale, grants: [...controllers.values()].map(controller => ({ id: controller.id, tabId: controller.tabId, state: controller.state })) }
  }
  void run().then(respond, error => respond({ error: error instanceof BrowserControlError ? error.code : 'browser_operation_failed' }))
  return true
})

void (async () => {
  const saved = await chrome.storage.session.get('browserOperations')
  if (Array.isArray(saved.browserOperations)) for (const value of saved.browserOperations.slice(-128)) {
    const entry = value as JournalEntry
    if (typeof entry.id === 'string' && BROWSER_ID.test(entry.id)) journal.set(entry.id, { ...entry, state: entry.state === 'pending' ? 'unknown' : entry.state })
  }
  await connect()
})().catch(() => disconnect('extension_initialization_failed'))
