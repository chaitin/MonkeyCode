/**
 * [INPUT]: 依赖 Electron WebContents.debugger、内置页面枚举与共享 CDP 页面执行器。
 * [OUTPUT]: 提供会话隔离的内置浏览器发现、授权、页面操作与下载适配。
 * [POS]: 复用扩展的快照/输入检查，发现时恢复持久页签；支持后台新建网页及宿主受限文件预览，不切换面板或系统焦点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { browserAutomation, browserDebugger } from './debugger-session'
import { EventEmitter } from 'node:events'
import type { EmbeddedDownloads } from './embedded-downloads'
import { BROWSER_BUILTIN_CONNECTION_ID, BrowserControlError, browserOrigin, type BrowserBridgeRequest, type BrowserExtensionEvent, type BrowserListedTab, type BrowserScope, type BrowserToolName, type BrowserWireResult } from '@monkeyai/protocol/browser'
import { BrowserPageController, type Cdp } from '../../../../browser-extension/src/page.ts'
import { embeddedBrowserPages, closeEmbeddedBrowserPage, restoreEmbeddedBrowserPages, openEmbeddedBrowserPage } from './research.ts'

export const EMBEDDED_CONNECTION = BROWSER_BUILTIN_CONNECTION_ID
export const EMBEDDED_TOOLS: BrowserToolName[] = ['browser_tabs', 'browser_close_tab', 'browser_snapshot', 'browser_screenshot', 'browser_navigate', 'browser_click', 'browser_hover', 'browser_drag', 'browser_select', 'browser_read', 'browser_evaluate', 'browser_fill', 'browser_press_key', 'browser_scroll', 'browser_wait', 'browser_frames', 'browser_dialogs', 'browser_handle_dialog', 'browser_file_inputs', 'browser_upload', 'browser_upload_files', 'browser_download', 'browser_list_downloads', 'browser_cancel_download']
export interface EmbeddedBrowserControl {
  readonly connectionId: string
  readonly tools: BrowserToolName[]
  list(scope: BrowserScope): BrowserListedTab[] | Promise<BrowserListedTab[]>
  open?(scope: BrowserScope, url: string, signal: AbortSignal): Promise<BrowserListedTab>
  request(scope: BrowserScope, request: BrowserBridgeRequest, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BrowserWireResult>
  on(event: 'event', listener: (scope: BrowserScope, event: BrowserExtensionEvent) => void): this
}

type Entry = { scope: BrowserScope; controller: BrowserPageController; downloads: EmbeddedDownloads; dispose(): void }
const sameScope = (a: BrowserScope, b: BrowserScope) => a.accountId === b.accountId && a.sessionId === b.sessionId

export class EmbeddedBrowser extends EventEmitter implements EmbeddedBrowserControl {
  readonly connectionId = EMBEDDED_CONNECTION
  readonly tools = EMBEDDED_TOOLS
  private entries = new Map<string, Entry>()
  private readonly pagesFor: typeof embeddedBrowserPages
  constructor(pagesFor = embeddedBrowserPages, private readonly restorePages = restoreEmbeddedBrowserPages, readonly open = openEmbeddedBrowserPage) { super(); this.pagesFor = pagesFor }

  async list(scope: BrowserScope): Promise<BrowserListedTab[]> {
    await this.restorePages(scope)
    return this.pagesFor(scope).flatMap(({ owner, contents, active }) => {
      try { browserOrigin(contents.getURL(), true) } catch { return [] }
      return [{ tabId: contents.id, url: contents.getURL(), title: contents.getTitle(), active, windowId: owner.id }]
    })
  }

  private release(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    entry.downloads.revoke(id)
    entry.controller.stop()
    entry.dispose()
  }

  async request(scope: BrowserScope, request: BrowserBridgeRequest, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<BrowserWireResult> {
    if (options.signal?.aborted) throw new BrowserControlError('cancelled')
    if (request.kind === 'list') return { data: await this.list(scope) }
    const id = 'grant' in request ? request.grant.id : 'grantId' in request ? request.grantId : ''
    let entry = this.entries.get(id)
    if (entry && !sameScope(entry.scope, scope)) throw new BrowserControlError('tab_not_granted')
    if (request.kind === 'revoke') { this.release(id); return {} }
    if (request.kind === 'grant') {
      if (entry) throw new BrowserControlError('tab_in_use')
      const page = this.pagesFor(scope).find(page => page.contents.id === request.grant.tabId)
      if (!page) throw new BrowserControlError('tab_not_granted')
      const { contents, owner } = page
      browserOrigin(contents.getURL(), true)
      const releaseDebugger = browserDebugger(contents)
      const backgroundThrottling = contents.getBackgroundThrottling()
      contents.setBackgroundThrottling(false)
      let focusIntent = 0
      const userInput = (_event: unknown, input: { type: string }) => {
        if (input.type === 'mouseDown' || input.type === 'keyDown') focusIntent++
      }
      const ownerBlurred = () => { focusIntent++ }
      const cdp: Cdp = {
        send: async <T>(_tab: number, method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T> => {
          if (contents.isDestroyed() || !contents.debugger.isAttached()) throw new BrowserControlError('browser_disconnected')
          // 只补偿自动化引起的焦点扰动；用户输入或切换窗口后，旧命令不得覆盖新焦点意图。
          const hostFocused = !owner.isDestroyed() && owner.isFocused() && owner.webContents.isFocused()
          const intent = focusIntent
          try { return await (sessionId ? contents.debugger.sendCommand(method, params, sessionId) : contents.debugger.sendCommand(method, params)) as T }
          finally {
            if (hostFocused && intent === focusIntent && !owner.isDestroyed() && owner.isFocused() && !owner.webContents.isFocused() && !contents.isDestroyed() && contents.isFocused()) owner.webContents.focus()
          }
        },
        tab: async () => ({ url: contents.getURL(), title: contents.getTitle() }),
      }
      const controller = new BrowserPageController(cdp, { ...request.grant }, process.platform === 'darwin', url => browserOrigin(url, true))
      const notify = (event: BrowserExtensionEvent) => this.emit('event', scope, event)
      const message = (_event: unknown, method: string, params: { targetInfo?: { type?: string }; sessionId?: string; type?: string; message?: string; defaultPrompt?: string; url?: string }, sessionId?: string) => {
        if (method === 'Target.attachedToTarget' && params.targetInfo?.type === 'iframe' && params.sessionId) void controller.attachedFrame(params.sessionId).catch(() => controller.frameChanged())
        else if (method === 'Target.detachedFromTarget' && params.sessionId) controller.detachedFrame(params.sessionId)
        else if (method === 'Page.javascriptDialogOpening') {
          try { controller.openDialog(params, sessionId || undefined); notify({ kind: 'dialog', grantId: id, dialog: controller.currentDialog }) }
          catch { controller.pause(); notify({ kind: 'paused', grantId: id, reason: 'origin_not_granted' }) }
        } else if (method === 'Page.javascriptDialogClosed') { controller.closeDialog(); notify({ kind: 'dialog', grantId: id }) }
        else if (['Page.frameNavigated', 'Page.navigatedWithinDocument', 'DOM.documentUpdated'].includes(method)) controller.frameChanged()
      }
      const detached = () => { this.release(id); notify({ kind: 'tab', grantId: id, reason: 'browser_disconnected' }) }
      entry = { scope: { ...scope }, controller, downloads: page.downloads, dispose: () => {
        contents.debugger.removeListener('message', message)
        contents.debugger.removeListener('detach', detached)
        contents.removeListener('destroyed', detached)
        contents.removeListener('before-mouse-event', userInput)
        contents.removeListener('before-input-event', userInput)
        owner.removeListener('blur', ownerBlurred)
        if (!contents.isDestroyed()) {
          contents.setBackgroundThrottling(backgroundThrottling)
          releaseDebugger()
        }
      } }
      this.entries.set(id, entry)
      contents.debugger.on('message', message)
      contents.debugger.on('detach', detached)
      contents.on('destroyed', detached)
      contents.on('before-mouse-event', userInput)
      contents.on('before-input-event', userInput)
      owner.on('blur', ownerBlurred)
      try {
        return await browserAutomation(contents, async () => {
          await cdp.send(contents.id, 'Emulation.setFocusEmulationEnabled', { enabled: true })
          return { page: await controller.initialize() }
        })
      }
      catch (error) { this.release(id); throw error }
    }
    if (!entry) throw new BrowserControlError('tab_not_granted')
    if (request.kind === 'pause') { entry.controller.pause(); return {} }
    if (request.kind === 'resume') {
      const target = this.pagesFor(scope).find(page => page.contents.id === entry!.controller.tabId)
      if (!target) throw new BrowserControlError('tab_not_granted')
      return browserAutomation(target.contents, async () => ({ page: await entry!.controller.resume({ ...request.grant }) }))
    }
    if (request.kind !== 'execute' || !this.tools.includes(request.tool)) throw new BrowserControlError('unsupported_capability')
    // 关闭面板后仍使用同一个已授权页面；页面被关闭/换会话则不能重新创建或串用。
    if (!this.pagesFor(scope).some(page => page.contents.id === entry!.controller.tabId)) throw new BrowserControlError('tab_not_granted')
    const target = this.pagesFor(scope).find(page => page.contents.id === entry!.controller.tabId)
    if (!target) throw new BrowserControlError('tab_not_granted')
    return browserAutomation(target.contents, async () => {
    if (request.tool === 'browser_close_tab') {
      const page = await entry.controller.prepareCommand(request.tool, request.revision, request.deadline, options.signal ?? new AbortController().signal)
      if (!closeEmbeddedBrowserPage(scope, entry.controller.tabId)) throw new BrowserControlError('tab_not_granted')
      this.release(id)
      return { page, data: { closed: true } }
    }
    if (request.expiresAt !== undefined) entry.controller.renew(request.expiresAt, request.revision)
    const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(Math.max(1, Math.min(options.timeoutMs ?? 30_000, request.deadline - Date.now())))])
    if (['browser_download', 'browser_list_downloads', 'browser_cancel_download'].includes(request.tool)) {
      const page = await entry.controller.prepareCommand(request.tool, request.revision, request.deadline, signal)
      if (this.entries.get(id) !== entry) throw new BrowserControlError('tab_not_granted')
      let data
      if (request.tool === 'browser_download') {
        const target = this.pagesFor(scope).find(page => page.contents.id === entry!.controller.tabId)
        if (!target) throw new BrowserControlError('tab_not_granted')
        data = await entry.downloads.start(id, target.contents, String(request.args.url), typeof request.args.filename === 'string' ? request.args.filename : undefined, signal, download => this.emit('event', scope, { kind: 'download', grantId: id, download }))
      } else if (request.tool === 'browser_list_downloads') data = entry.downloads.list(id)
      else data = entry.downloads.cancel(id, String(request.args.downloadId))
      return { page, data }
    }
    return entry!.controller.execute(request.tool, request.args, request.revision, request.deadline, signal, request.files)
    })
  }
}
