/**
 * [INPUT]: 依赖 protocol/browser 的工具契约；依赖 frames 的文档身份、targets 的控件检查、keys 的键位和 content 的正文分页。
 * [OUTPUT]: 导出 BrowserPageController 与 Cdp，提供快照、分页、键鼠、表单与文件操作；截图有限重试文档变化，脚本弹窗返回待处理状态，明确完成的脚本异常不锁住页面。
 * [POS]: 扩展与桌面内置浏览器共用的单标签页执行器；宿主注入 CDP 与默认限网页的 URL 校验，各 frame 独立保存快照；元素引用绑定文档，密码可写但快照不回显。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BROWSER_TEXT_LIMIT, BrowserControlError, browserOrigin, browserToolAccess, type BrowserDialog, type BrowserExtensionGrant, type BrowserNode, type BrowserPage, type BrowserSnapshot, type BrowserToolArguments, type BrowserToolName, type BrowserUploadPath, type BrowserWireResult } from '@monkeyai/protocol/browser'

import { BrowserFrames, type Cdp, type Frame } from './frames.ts'
import { CUSTOM_TARGET_LIMIT, TARGET_STYLES, customClickCandidates, protectedTargets, inspectTarget, setControlValue, type DOMSnapshot, type TargetDetails } from './targets.ts'
import { browserKey } from './keys.ts'
import { readPageText } from './content.ts'
export type { Cdp } from './frames.ts'

interface AXNode {
  frameId?: string
  nodeId: string
  parentId?: string
  backendDOMNodeId?: number
  ignored?: boolean
  role?: { value?: string }
  name?: { value?: string }
  value?: { value?: unknown }
  properties?: { name: string; value: { value?: unknown } }[]
  childIds?: string[]
}
interface Element { backendNodeId: number; role: string; name: string; frameHandle: string }
interface ActionContext { signal: AbortSignal; deadline: number; mutated: boolean; focus?: Element; check(): void }
const INTERACTIVE = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'slider', 'spinbutton', 'treeitem', 'Date', 'DateTime', 'InputTime', 'ColorWell'])
const SILENT_ROLES = new Set(['generic', 'none', 'InlineTextBox'])
const SNAPSHOT_NODE_LIMIT = 1000
const SNAPSHOT_BYTE_LIMIT = 60 * 1024

function clipped(value: unknown, limit: number): string { return String(value ?? '').slice(0, limit) }

export class BrowserPageController {
  private cdp: Cdp
  private readonly mac: boolean
  private readonly validateUrl: (url: string) => string
  private grant: BrowserExtensionGrant
  private documentVersion = crypto.randomUUID()
  private snapshotId = ''
  private snapshots = new Map<string, { id: string; refs: Map<string, Element> }>()
  private refs = new Map<string, Element>()
  private paused = false
  private observeWhilePaused = false
  private stopped = false
  private controlVersion = 0
  private pageUrl = ''
  private frameId = ''
  private loaderId = ''
  private frames: BrowserFrames
  private activeFrame: Frame | undefined
  private snapshotFrame = ''
  private dialog: (BrowserDialog & { sessionId?: string }) | undefined
  private dialogWaiters = new Set<() => void>()
  private releaseMouse: { x: number; y: number; button: string; clickCount: number; sessionId?: string } | undefined
  private lastPage: BrowserPage | undefined

  constructor(cdp: Cdp, grant: BrowserExtensionGrant, mac = /Mac/.test(navigator.userAgent), validateUrl: (url: string) => string = browserOrigin) { this.validateUrl = validateUrl; this.cdp = cdp; this.grant = grant; this.mac = mac; this.frames = new BrowserFrames(cdp, grant.tabId, validateUrl) }
  get tabId(): number { return this.grant.tabId }
  get id(): string { return this.grant.id }
  get revision(): number { return this.grant.revision }
  get mainFrameId(): string { return this.frameId }
  get state(): 'ready' | 'paused' { return this.paused || this.stopped ? 'paused' : 'ready' }
  get currentDialog(): BrowserDialog | undefined { if (!this.dialog) return undefined; const { sessionId: _session, ...dialog } = this.dialog; return dialog }
  async prepareCommand(tool: BrowserToolName, revision: number, deadline: number, signal: AbortSignal): Promise<BrowserPage> {
    this.assertLive(revision, signal, deadline, browserToolAccess(tool) === 'observe')
    if (this.dialog && !['browser_dialogs', 'browser_handle_dialog'].includes(tool)) throw new BrowserControlError('dialog_open')
    return this.page()
  }
  openDialog(value: { type?: string; message?: string; defaultPrompt?: string; url?: string }, sessionId?: string): void {
    if (!['alert', 'confirm', 'prompt', 'beforeunload'].includes(value.type ?? '')) return
    if (value.url) this.validateUrl(value.url)
    this.dialog = { id: crypto.randomUUID(), type: value.type as BrowserDialog['type'], message: clipped(value.message, 4096), defaultPrompt: clipped(value.defaultPrompt, 1024), sessionId }
    for (const notify of this.dialogWaiters) notify()
  }
  closeDialog(): void { this.dialog = undefined }

  async initialize(): Promise<BrowserPage> {
    await this.cdp.send(this.tabId, 'Page.enable')
    await this.cdp.send(this.tabId, 'DOM.enable')
    await this.cdp.send(this.tabId, 'Accessibility.enable')
    await this.cdp.send(this.tabId, 'Runtime.enable')
    await this.frames.autoAttach()
    const deadline = Date.now() + 9000
    while (!this.stopped && Date.now() < deadline) {
      try { return await this.page() } catch (error) { if (!(error instanceof BrowserControlError) || error.code !== 'page_not_ready') throw error }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new BrowserControlError(this.stopped ? 'cancelled' : 'page_not_ready')
  }
  invalidate(): void { this.documentVersion = crypto.randomUUID(); this.snapshotId = ''; this.refs.clear(); this.snapshots.clear(); this.frames.invalidate() }
  async attachedFrame(sessionId: string): Promise<void> { await this.frames.attach(sessionId); this.invalidate() }
  detachedFrame(sessionId: string): void { this.frames.detached(sessionId); this.invalidate() }
  frameChanged(): void { this.invalidate() }
  pause(allowObserve = false): void { this.controlVersion++; this.paused = true; this.observeWhilePaused = allowObserve; this.invalidate() }
  stop(): void { this.stopped = true; this.pause() }
  renew(expiresAt: number, revision: number): void {
    if (revision !== this.grant.revision || !Number.isFinite(expiresAt) || expiresAt !== 0 && expiresAt <= Date.now()) throw new BrowserControlError('invalid_grant')
    this.grant.expiresAt = expiresAt
  }
  async resume(grant: BrowserExtensionGrant): Promise<BrowserPage> {
    if (this.stopped || grant.id !== this.id || grant.tabId !== this.tabId || grant.revision <= this.revision) throw new BrowserControlError('stale_grant')
    const controlVersion = ++this.controlVersion
    this.grant = grant
    this.invalidate()
    const page = await this.page()
    if (this.stopped || controlVersion !== this.controlVersion) throw new BrowserControlError('stale_grant')
    this.paused = false
    this.observeWhilePaused = false
    return page
  }
  navigation(url?: string): void {
    this.invalidate()
    if (url) {
      this.pageUrl = url
      try { this.validateUrl(url) } catch { this.paused = true }
    }
  }
  async page(): Promise<BrowserPage> {
    if (this.dialog && this.lastPage) return { ...this.lastPage }
    const root = await this.frames.refresh()
    const { url, id: frameId, loaderId } = root
    if (!url || url === 'about:blank') throw new BrowserControlError('page_not_ready')
    try { this.validateUrl(url) } catch { this.pause(); throw new BrowserControlError('origin_not_granted') }
    if (this.frameId && (this.frameId !== frameId || this.loaderId !== loaderId)) this.invalidate()
    this.frameId = frameId; this.loaderId = loaderId
    this.pageUrl = url
    const tab = await this.cdp.tab(this.tabId)
    return this.lastPage = { url, title: clipped(tab.title, 1024), documentVersion: this.documentVersion }
  }
  private assertLive(revision: number, signal: AbortSignal, deadline: number, observe: boolean): void {
    if (signal.aborted) throw new BrowserControlError('cancelled')
    if (Date.now() > deadline) throw new BrowserControlError('operation_timeout')
    if (this.stopped) throw new BrowserControlError('tab_not_granted')
    if (this.paused && !(observe && this.observeWhilePaused)) throw new BrowserControlError('paused')
    if (this.grant.revision !== revision) throw new BrowserControlError('stale_grant')
    if (this.grant.expiresAt > 0 && Date.now() > this.grant.expiresAt) throw new BrowserControlError('grant_expired')
    if (this.pageUrl) this.validateUrl(this.pageUrl)
  }
  private observed(args: BrowserToolArguments): void {
    const entry = [...this.snapshots.entries()].find(([, snapshot]) => snapshot.id === args.snapshotId)
    if (!entry) throw new BrowserControlError('stale_ref')
    this.snapshotFrame = entry[0]; this.snapshotId = entry[1].id; this.refs = entry[1].refs
  }
  private async read<T>(method: string, params: Record<string, unknown>, ctx: ActionContext): Promise<T> {
    ctx.check()
    if (this.dialog) throw new BrowserControlError('dialog_open')
    if (this.activeFrame) this.authorizeFrame(this.frames.resolve(this.activeFrame.handle))
    const result = await this.dispatch<T>(method, params, ctx, this.activeFrame?.sessionId)
    if (result === undefined && this.dialog) throw new BrowserControlError('dialog_open')
    ctx.check()
    return result as T
  }
  private async input(method: string, params: Record<string, unknown>, ctx: ActionContext): Promise<void> {
    ctx.check()
    if (this.dialog) return
    if (this.activeFrame) this.authorizeFrame(this.frames.resolve(this.activeFrame.handle))
    if (method === 'Input.dispatchKeyEvent' || method === 'Input.insertText') await this.keyboardTarget(ctx)
    ctx.check()
    ctx.mutated = true
    await this.dispatch(method, params, ctx, method.startsWith('DOM.') || method === 'Input.dispatchMouseEvent' ? this.activeFrame?.sessionId : undefined)
  }
  /** Keyboard input goes to actual focus, which page scripts can move independently of a snapshot. */
  private async keyboardTarget(ctx: ActionContext): Promise<void> {
    interface Remote { objectId?: string }
    interface Node { backendNodeId: number; nodeName: string; frameId?: string; shadowRoots?: { backendNodeId: number }[] }
    let frame = this.selectFrame()
    const objects: { id: string; sessionId?: string }[] = []
    const remember = (object: Remote | undefined): string | undefined => {
      if (object?.objectId) objects.push({ id: object.objectId, sessionId: frame.sessionId })
      return object?.objectId
    }
    const send = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      ctx.check()
      this.authorizeFrame(this.frames.resolve(frame.handle))
      const result = await this.dispatch<T>(method, params, ctx, frame.sessionId)
      ctx.check()
      if (this.dialog) throw new BrowserControlError('dialog_open')
      if (!result) throw new BrowserControlError('target_not_interactable')
      return result
    }
    try {
      let objectId: string | undefined
      for (let depth = 0; depth < 64; depth++) {
        this.authorizeFrame(this.frames.resolve(frame.handle))
        if (!objectId) {
          const contextId = await this.frames.world(frame)
          objectId = remember((await send<{ result: Remote }>('Runtime.evaluate', { expression: 'document.activeElement', contextId })).result)
        }
        if (!objectId) throw new BrowserControlError('target_not_interactable')
        const { node } = await send<{ node: Node }>('DOM.describeNode', { objectId, depth: 0, pierce: true })
        if (['IFRAME', 'FRAME', 'OBJECT', 'EMBED'].includes(node.nodeName.toUpperCase())) {
          const child = this.frames.all().find(child => child.id === node.frameId && child.parentId === frame.id)
          if (!child) throw new BrowserControlError('unsupported_target')
          frame = child; objectId = undefined
          continue // Authorize the child before observing anything inside it.
        }
        const { result } = await send<{ result: { value?: string } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function() { return String(this.type || "").toLowerCase(); }', returnByValue: true })
        if (result.value === 'file') throw new BrowserControlError('unsupported_target')
        let focused: string | undefined
        for (const shadow of node.shadowRoots ?? []) {
          const root = remember((await send<{ object: Remote }>('DOM.resolveNode', { backendNodeId: shadow.backendNodeId, executionContextId: await this.frames.world(frame) })).object)
          if (!root) continue
          focused = remember((await send<{ result: Remote }>('Runtime.callFunctionOn', { objectId: root, functionDeclaration: 'function() { return this.activeElement; }' })).result)
          if (focused) break
        }
        if (focused) { objectId = focused; continue }
        if (ctx.focus && (ctx.focus.backendNodeId !== node.backendNodeId || ctx.focus.frameHandle !== frame.handle)) throw new BrowserControlError('target_not_interactable')
        return
      }
      throw new BrowserControlError('target_not_interactable')
    } finally {
      await Promise.allSettled(objects.map(object => this.cdp.send(this.tabId, 'Runtime.releaseObject', { objectId: object.id }, object.sessionId)))
    }
  }
  private dispatch<T = Record<string, unknown>>(method: string, params: Record<string, unknown>, ctx: ActionContext, sessionId?: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const cleanup = () => { this.dialogWaiters.delete(opened); ctx.signal.removeEventListener('abort', abort) }
      const opened = () => { cleanup(); resolve(undefined) }
      const abort = () => { cleanup(); reject(new BrowserControlError('cancelled')) }
      this.dialogWaiters.add(opened); ctx.signal.addEventListener('abort', abort, { once: true })
      if (ctx.signal.aborted) { abort(); return }
      void this.cdp.send<T>(this.tabId, method, params, sessionId).then(result => { cleanup(); resolve(result) }, error => { cleanup(); reject(error) })
    })
  }
  private authorizeFrame(frame: Frame): void {
    const entries = this.frames.all()
    let current: Frame | undefined = frame
    const seen = new Set<string>()
    while (current) {
      if (seen.has(current.id) || !current.origin) throw new BrowserControlError('frame_origin_not_granted')
      seen.add(current.id)
      if (!current.parentId) break
      current = entries.find(entry => entry.id === current!.parentId)
      if (!current) throw new BrowserControlError('stale_ref')
    }
  }
  private selectFrame(handle?: string): Frame {
    const frame = this.frames.resolve(handle)
    this.authorizeFrame(frame)
    return frame
  }
  private async world(ctx: ActionContext): Promise<number> {
    ctx.check()
    const frame = this.activeFrame ?? this.selectFrame()
    this.authorizeFrame(frame)
    const context = await this.frames.world(frame)
    ctx.check()
    return context
  }
  async execute(tool: BrowserToolName, args: BrowserToolArguments, revision: number, deadline: number, signal: AbortSignal, files?: BrowserUploadPath[]): Promise<BrowserWireResult> {
    const ctx: ActionContext = { signal, deadline, mutated: false, check: () => this.assertLive(revision, signal, deadline, browserToolAccess(tool) === 'observe' || tool === 'browser_handle_dialog') }
    try {
      ctx.check()
      if (this.dialog && !['browser_dialogs', 'browser_handle_dialog'].includes(tool)) throw new BrowserControlError('dialog_open')
      await this.page()
      ctx.check()
      this.activeFrame = undefined
      if (['browser_snapshot', 'browser_read', 'browser_evaluate', 'browser_wait', 'browser_file_inputs'].includes(tool)) this.activeFrame = this.selectFrame(typeof args.frameId === 'string' ? args.frameId : undefined)
      if (['browser_click', 'browser_hover', 'browser_drag', 'browser_select', 'browser_fill', 'browser_press_key', 'browser_scroll', 'browser_upload'].includes(tool)) { this.observed(args); this.activeFrame = this.selectFrame(this.snapshotFrame) }
      let data: unknown
      if (tool === 'browser_file_inputs') {
        data = await this.fileInputs(ctx)
      } else if (tool === 'browser_upload') {
        const element = this.refs.get(String(args.ref))
        if (!element || !files || !files.length || files.some(file => typeof file.path !== 'string' || !/^(\/|[A-Za-z]:[\\/])/.test(file.path))) throw new BrowserControlError('upload_not_granted')
        const details = await this.fileInput(element.backendNodeId, ctx)
        if (!details || details.name !== element.name || details.disabled) throw new BrowserControlError('stale_ref')
        if (files.length > 1 && !details.multiple) throw new BrowserControlError('upload_file_limit')
        await this.input('DOM.setFileInputFiles', { backendNodeId: element.backendNodeId, files: files.map(file => file.path) }, ctx)
        data = { uploaded: true, files: files.map(file => ({ name: file.name, size: file.size })) }
      } else if (tool === 'browser_dialogs') {
        data = this.currentDialog ? [this.currentDialog] : []
      } else if (tool === 'browser_handle_dialog') {
        const dialog = this.dialog
        if (!dialog || args.dialogId !== dialog.id) throw new BrowserControlError('stale_dialog')
        if (args.promptText !== undefined && (dialog.type !== 'prompt' || args.action !== 'accept')) throw new BrowserControlError('invalid_browser_arguments')
        ctx.mutated = true
        await this.dispatch('Page.handleJavaScriptDialog', { accept: args.action === 'accept', ...(args.promptText !== undefined ? { promptText: args.promptText } : {}) }, ctx, dialog.sessionId)
        if (this.dialog?.id === dialog.id) this.dialog = undefined
        if (this.releaseMouse) {
          const { sessionId, ...point } = this.releaseMouse; this.releaseMouse = undefined
          await this.dispatch('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point }, ctx, sessionId)
        }
        data = { handled: dialog.id, action: args.action }
      } else if (tool === 'browser_frames') {
        data = this.frames.all().map(frame => {
          let allowed = true
          try { this.authorizeFrame(frame) } catch { allowed = false }
          return { id: frame.handle, parentId: this.frames.all().find(parent => parent.id === frame.parentId)?.handle, url: frame.url, name: frame.name, allowed, main: frame.id === this.frameId }
        })
      } else if (tool === 'browser_evaluate') {
        ctx.check(); ctx.mutated = true
        const contextId = await this.world(ctx)
        const response = await this.dispatch<{ result: { value?: unknown; type: string; description?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression: String(args.expression), contextId, awaitPromise: true, returnByValue: true, userGesture: true, timeout: Math.max(1, ctx.deadline - Date.now()) }, ctx, this.activeFrame?.sessionId)
        // 弹窗只中断等待，脚本仍在原处等待用户选择；不得把它当作失败重放。
        if (!response && this.dialog) data = { executionPending: true, dialog: this.currentDialog }
        else {
          if (!response) throw new BrowserControlError('page_script_failed')
          if (response.exceptionDetails) {
            // CDP 已返回脚本执行结果；普通异常不是连接中断，不把后续页面操作锁成未知结果。
            ctx.mutated = false
            throw new BrowserControlError('page_script_failed', clipped(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text, 2048) + '\nThe script finished with an exception. Earlier changes were not rolled back; inspect the page before retrying.')
          }
          data = { value: response.result.value ?? null, type: response.result.type }
        }
      } else if (tool === 'browser_read') {
        const response = await this.read<{ result: { value: unknown } }>('Runtime.evaluate', { expression: '(' + readPageText.toString() + ')(' + Number(args.offset ?? 0) + ',' + Number(args.limit ?? BROWSER_TEXT_LIMIT) + ')', contextId: await this.world(ctx), returnByValue: true }, ctx)
        data = response.result.value
      } else if (tool === 'browser_snapshot') {
        data = await this.snapshot(ctx)
      } else if (tool === 'browser_screenshot') {
        return await this.screenshot(ctx)
      } else if (tool === 'browser_navigate') {
        const url = String(args.url)
        this.validateUrl(url)
        this.invalidate()
        ctx.mutated = true
        const response = await this.dispatch<{ errorText?: string; loaderId?: string }>('Page.navigate', { url }, ctx)
        if (response?.errorText) throw new BrowserControlError('navigation_failed')
        if (!this.dialog) await this.wait({ condition: 'ready' }, ctx, response?.loaderId)
        data = this.dialog ? { navigationPending: true, dialog: this.currentDialog } : { navigated: true }
      } else if (['browser_click', 'browser_hover', 'browser_drag', 'browser_select', 'browser_fill'].includes(tool)) {
        this.observed(args)
        const element = this.refs.get(String(args.ref))
        if (!element) throw new BrowserControlError('stale_ref')
        const located = await this.locate(element, ctx)
        this.observed(args)
        if (tool === 'browser_hover') {
          await this.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: located.x, y: located.y }, ctx)
        } else if (tool === 'browser_drag') {
          const target = this.refs.get(String(args.targetRef))
          if (!target) throw new BrowserControlError('stale_ref')
          const destination = await this.locate(target, ctx)
          const source = await this.locate(element, ctx, false)
          await this.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: source.x, y: source.y }, ctx)
          await this.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: source.x, y: source.y, button: 'left', clickCount: 1 }, ctx)
          try {
            for (let step = 1; step <= 10; step++) await this.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: source.x + (destination.x - source.x) * step / 10, y: source.y + (destination.y - source.y) * step / 10, button: 'left', buttons: 1 }, ctx)
          } finally { await this.cdp.send(this.tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: destination.x, y: destination.y, button: 'left', clickCount: 1 }, this.activeFrame?.sessionId) }
        } else if (tool === 'browser_select' || tool === 'browser_fill' && ['date', 'datetime-local', 'time', 'month', 'week', 'color', 'range'].includes(located.type)) {
          if (located.readOnly) throw new BrowserControlError('target_not_interactable')
          const { object } = await this.read<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId: element.backendNodeId, executionContextId: await this.world(ctx) }, ctx)
          if (!object.objectId) throw new BrowserControlError('stale_ref')
          try {
            ctx.check(); ctx.mutated = true
            const response = await this.read<{ result: { value?: boolean }; exceptionDetails?: unknown }>('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: setControlValue.toString(), arguments: [{ value: tool === 'browser_select' ? args.values : args.text }], returnByValue: true }, ctx)
            if (response.exceptionDetails) throw new BrowserControlError('invalid_input_value')
            data = { inputDispatched: true, valueMatches: response.result.value === true }
          } finally { await this.cdp.send(this.tabId, 'Runtime.releaseObject', { objectId: object.objectId }, this.activeFrame?.sessionId).catch(() => {}) }
        } else if (tool === 'browser_click') {
          await this.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: located.x, y: located.y }, ctx)
          for (let clickCount = 1; clickCount <= Number(args.clickCount ?? 1); clickCount++) {
            await this.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: located.x, y: located.y, button: args.button ?? 'left', clickCount }, ctx)
            if (this.dialog) { this.releaseMouse = { x: located.x, y: located.y, button: String(args.button ?? 'left'), clickCount, sessionId: this.activeFrame?.sessionId }; break }
            await this.dispatch('Input.dispatchMouseEvent', { type: 'mouseReleased', x: located.x, y: located.y, button: args.button ?? 'left', clickCount }, ctx, this.activeFrame?.sessionId)
          }
        } else {
          if (!located.editable || ['file', 'hidden'].includes(located.type)) throw new BrowserControlError('unsupported_target')
          if (located.readOnly) throw new BrowserControlError('target_not_interactable')
          await this.input('DOM.focus', { backendNodeId: element.backendNodeId }, ctx)
          ctx.focus = element
          await this.key('SelectAll', ctx)
          if (args.text === '') await this.key('Backspace', ctx)
          else await this.input('Input.insertText', { text: args.text }, ctx)
          let valueMatches = false
          try {
            const { object } = await this.read<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId: element.backendNodeId, executionContextId: await this.world(ctx) }, ctx)
            if (object.objectId) {
              try {
                const result = await this.read<{ result: { value?: boolean } }>('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function(expected) { return this.isConnected && (this.isContentEditable ? this.textContent : this.value) === expected; }', arguments: [{ value: args.text }], returnByValue: true }, ctx)
                valueMatches = result.result.value === true
              } finally { await this.cdp.send(this.tabId, 'Runtime.releaseObject', { objectId: object.objectId }, this.activeFrame?.sessionId).catch(() => {}) }
            }
          } catch { ctx.check() /* A replaced control cannot confirm its old node's value. */ }
          data = { inputDispatched: true, valueMatches }
        }
        data ??= { inputDispatched: true, ...(this.currentDialog ? { dialog: this.currentDialog } : {}) }
      } else if (tool === 'browser_press_key') {
        this.observed(args)
        await this.key(String(args.key), ctx)
        data = { inputDispatched: true }
      } else if (tool === 'browser_scroll') {
        this.observed(args)
        type Viewport = { width: number; height: number; x: number; y: number }
        const viewport = async (): Promise<Viewport> => (await this.read<{ result: { value: Viewport } }>('Runtime.evaluate', { expression: '({width:innerWidth,height:innerHeight,x:scrollX,y:scrollY})', contextId: await this.world(ctx), returnByValue: true }, ctx)).result.value
        const metrics = await viewport()
        const pixels = Number(args.pixels ?? 600), direction = args.direction
        const point = await this.frames.inputPoint(this.activeFrame ?? this.selectFrame(), { x: metrics.width / 2, y: metrics.height / 2 })
        await this.input('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: direction === 'left' ? -pixels : direction === 'right' ? pixels : 0, deltaY: direction === 'up' ? -pixels : direction === 'down' ? pixels : 0 }, ctx)
        let after = await viewport()
        const scrollDeadline = Math.min(ctx.deadline, Date.now() + 300)
        while (after.x === metrics.x && after.y === metrics.y && Date.now() < scrollDeadline) {
          await this.tick(ctx, 25)
          after = await viewport()
        }
        data = { scrolled: true, scrollX: after.x, scrollY: after.y }
      } else if (tool === 'browser_wait') {
        await this.wait(args, ctx)
        data = { matched: true }
      } else throw new BrowserControlError('unsupported_capability')
      ctx.check()
      return { page: await this.page(), data }
    } catch (error) {
      const code = error instanceof BrowserControlError ? error.code : 'browser_operation_failed'
      throw new BrowserControlError(code, error instanceof BrowserControlError ? error.recovery : '', ctx.mutated)
    }
  }
  private async screenshot(ctx: ActionContext): Promise<BrowserWireResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const document = this.documentVersion
      const { data } = await this.read<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 60, captureBeyondViewport: false }, ctx)
      if (data.length > Math.ceil(2 * 1024 * 1024 * 4 / 3)) throw new BrowserControlError('screenshot_too_large')
      // 事件可能迟于截图回执；重新核对已提交文档，不能给旧图片标上新文档身份。
      const page = await this.page()
      ctx.check()
      if (document !== this.documentVersion) continue
      return { page, image: { data, mimeType: 'image/jpeg' } }
    }
    throw new BrowserControlError('stale_ref')
  }
  private async snapshot(ctx: ActionContext): Promise<BrowserSnapshot> {
    const document = this.documentVersion
    const frame = this.activeFrame ?? this.selectFrame()
    const { nodes } = await this.read<{ nodes: AXNode[] }>('Accessibility.getFullAXTree', { frameId: frame.id }, ctx)
    const dom = await this.read<DOMSnapshot>('DOMSnapshot.captureSnapshot', { computedStyles: TARGET_STYLES }, ctx)
    const protectedNodes = protectedTargets(dom, frame.id)
    const byId = new Map(nodes.map(node => [node.nodeId, node]))
    const output: BrowserNode[] = [], refs = new Map<string, Element>(), seen = new Set<string>()
    let bytes = 0, omitted = 0
    const nodeBytes = (node: BrowserNode) => new TextEncoder().encode(JSON.stringify(node)).length
    const append = (item: BrowserNode, element?: Element) => {
      const size = nodeBytes(item)
      // 先裁减普通正文，避免长页面挤掉已观察到的交互入口。
      if (element) {
        let index = output.length - 1
        while (index >= 0 && (output.length >= SNAPSHOT_NODE_LIMIT || bytes + size > SNAPSHOT_BYTE_LIMIT)) {
          if (!output[index].ref) { bytes -= nodeBytes(output[index]); output.splice(index, 1); omitted++ }
          index--
        }
      }
      if (output.length >= SNAPSHOT_NODE_LIMIT || bytes + size > SNAPSHOT_BYTE_LIMIT) { omitted++; return }
      bytes += size; output.push(item)
      if (element && item.ref) refs.set(item.ref, element)
    }
    const visit = (node: AXNode, depth: number) => {
      if (seen.has(node.nodeId)) return
      seen.add(node.nodeId)
      const role = clipped(node.role?.value, 80), name = clipped(node.name?.value, 2048)
      if (role.toLowerCase() === 'iframe' || node.frameId && node.frameId !== frame.id) {
        append({ role: 'iframe', name, value: 'Use browser_frames and a frame-specific snapshot to inspect this frame.', depth })
        return
      }
      if (!node.ignored && !SILENT_ROLES.has(role) && (name || INTERACTIVE.has(role))) {
        const properties = new Map((node.properties ?? []).map(p => [p.name, p.value.value]))
        const item: BrowserNode = { role, name, depth }
        // 密码可作为交互目标，但快照不回显其内容；普通表单值保留。
        if (properties.get('protected') || node.backendDOMNodeId && protectedNodes.has(node.backendDOMNodeId)) item.protected = true
        else if (typeof node.value?.value === 'string' || typeof node.value?.value === 'number') item.value = clipped(node.value.value, 4096)
        for (const prop of ['disabled', 'expanded'] as const) if (typeof properties.get(prop) === 'boolean') item[prop] = properties.get(prop) as boolean
        const checked = properties.get('checked')
        if (checked === true || checked === 'true') item.checked = true
        else if (checked === false || checked === 'false') item.checked = false
        else if (checked === 'mixed') item.checked = 'mixed'
        if (INTERACTIVE.has(role) && node.backendDOMNodeId) item.ref = 'e' + (refs.size + 1)
        append(item, item.ref ? { backendNodeId: node.backendDOMNodeId!, role, name, frameHandle: frame.handle } : undefined)
        if (item.protected) return
      }
      for (const id of node.childIds ?? []) { const child = byId.get(id); if (child) visit(child, Math.min(depth + 1, 40)) }
    }
    for (const node of nodes) if (!node.parentId || !byId.has(node.parentId)) visit(node, 0)
    const semanticTargets = new Set(nodes.filter(node => INTERACTIVE.has(node.role?.value ?? '') || node.properties?.some(property => property.name === 'protected' && property.value.value)).map(node => node.backendDOMNodeId).filter((id): id is number => id !== undefined))
    const candidates = customClickCandidates(dom, frame.id, semanticTargets)
    const byBackendId = new Map(candidates.map(candidate => [candidate.backendNodeId, candidate]))
    const covered = new Set<number>()
    let inspected = 0
    for (const { backendNodeId, parentId } of candidates) {
      if (covered.has(backendNodeId)) continue
      if (inspected >= CUSTOM_TARGET_LIMIT || refs.size >= SNAPSHOT_NODE_LIMIT) { omitted++; continue }
      inspected++
      let details: TargetDetails
      try { details = await this.inspect(backendNodeId, ctx, true) } catch (error) {
        ctx.check()
        if (error instanceof BrowserControlError && !['stale_ref', 'target_not_interactable'].includes(error.code)) throw error
        continue // DOM 可能在两个快照之间替换；不为无法核实的节点创建引用。
      }
      if (!details.visible || !details.name) continue
      const item: BrowserNode = { ref: 'e' + (refs.size + 1), role: 'clickable', name: details.name, disabled: details.disabled, depth: 0 }
      append(item, { backendNodeId, role: item.role, name: item.name, frameHandle: frame.handle })
      for (let parent = parentId; parent !== undefined && !covered.has(parent); parent = byBackendId.get(parent)?.parentId) covered.add(parent)
    }
    if (document !== this.documentVersion) throw new BrowserControlError('stale_ref')
    this.snapshotId = crypto.randomUUID()
    this.refs = refs
    this.snapshotFrame = frame.handle
    this.snapshots.set(frame.handle, { id: this.snapshotId, refs })
    return { snapshotId: this.snapshotId, frameId: frame.handle, nodes: output, truncated: omitted > 0, omitted }
  }
  private async fileInput(backendNodeId: number, ctx: ActionContext): Promise<{ name: string; multiple: boolean; disabled: boolean; accept: string } | null> {
    const { object } = await this.read<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId, executionContextId: await this.world(ctx) }, ctx)
    if (!object.objectId) return null
    try {
      const result = await this.read<{ result: { value?: { name: string; multiple: boolean; disabled: boolean; accept: string } }; exceptionDetails?: unknown }>('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: `function() { if (this.ownerDocument!==document||this.tagName!=='INPUT'||this.type!=='file'||!this.isConnected) return null; return {name:(this.getAttribute('aria-label')||Array.from(this.labels||[]).map(l=>l.textContent).join(' ')||this.name||'File upload').slice(0,512),multiple:!!this.multiple,disabled:!!this.disabled,accept:String(this.accept||'').slice(0,512)}; }`, returnByValue: true }, ctx)
      return result.exceptionDetails ? null : result.result.value ?? null
    } finally { await this.cdp.send(this.tabId, 'Runtime.releaseObject', { objectId: object.objectId }, this.activeFrame?.sessionId).catch(() => {}) }
  }
  private async fileInputs(ctx: ActionContext): Promise<BrowserSnapshot> {
    const frame = this.activeFrame ?? this.selectFrame(), version = this.documentVersion
    await this.read('DOM.getDocument', { depth: 0 }, ctx)
    const search = await this.read<{ searchId: string; resultCount: number }>('DOM.performSearch', { query: 'input[type=file]', includeUserAgentShadowDOM: true }, ctx)
    const nodes: BrowserNode[] = [], refs = new Map<string, Element>()
    try {
      if (search.resultCount) {
        const { nodeIds } = await this.read<{ nodeIds: number[] }>('DOM.getSearchResults', { searchId: search.searchId, fromIndex: 0, toIndex: Math.min(200, search.resultCount) }, ctx)
        for (const nodeId of nodeIds) {
          if (nodes.length >= 20) break
          const { node } = await this.read<{ node: { backendNodeId: number } }>('DOM.describeNode', { nodeId, depth: 0 }, ctx)
          const details = await this.fileInput(node.backendNodeId, ctx).catch(error => { ctx.check(); if (error instanceof BrowserControlError) throw error; return null })
          if (!details) continue
          const ref = 'f' + (nodes.length + 1)
          refs.set(ref, { backendNodeId: node.backendNodeId, role: 'fileinput', name: details.name, frameHandle: frame.handle })
          nodes.push({ ref, role: 'fileinput', name: details.name, disabled: details.disabled, value: JSON.stringify({ multiple: details.multiple, accept: details.accept }), depth: 0, frameId: frame.handle })
        }
      }
    } finally { await this.cdp.send(this.tabId, 'DOM.discardSearchResults', { searchId: search.searchId }, frame.sessionId).catch(() => {}) }
    if (version !== this.documentVersion) throw new BrowserControlError('stale_ref')
    this.refs = refs; this.snapshotId = crypto.randomUUID(); this.snapshotFrame = frame.handle
    this.snapshots.set(frame.handle, { id: this.snapshotId, refs })
    return { snapshotId: this.snapshotId, frameId: frame.handle, nodes, truncated: search.resultCount > 200 || nodes.length === 20, omitted: Math.max(0, search.resultCount - nodes.length) }
  }
  private async locate(element: Element, ctx: ActionContext, scroll = true): Promise<{ x: number; y: number; editable: boolean; type: string; readOnly?: boolean }> {
    if (element.role !== 'clickable') {
      const { nodes } = await this.read<{ nodes: AXNode[] }>('Accessibility.getPartialAXTree', { backendNodeId: element.backendNodeId, fetchRelatives: false }, ctx)
      const node = nodes.find(n => n.backendDOMNodeId === element.backendNodeId)
      if (!node || node.ignored || clipped(node.role?.value, 80) !== element.role || clipped(node.name?.value, 2048) !== element.name) throw new BrowserControlError('stale_ref')
    }
    if (scroll) await this.read('DOM.scrollIntoViewIfNeeded', { backendNodeId: element.backendNodeId }, ctx)
    const details = await this.inspect(element.backendNodeId, ctx, element.role === 'clickable')
    if (element.role === 'clickable' && details.name !== element.name) throw new BrowserControlError('stale_ref')
    if (!details.valid) throw new BrowserControlError('target_not_interactable')
    const point = await this.frames.inputPoint(this.activeFrame ?? this.selectFrame(element.frameHandle), details)
    ctx.check()
    return { ...details, ...point }
  }
  private async inspect(backendNodeId: number, ctx: ActionContext, includeName: boolean): Promise<TargetDetails> {
    const { object } = await this.read<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId, executionContextId: await this.world(ctx) }, ctx)
    if (!object.objectId) throw new BrowserControlError('stale_ref')
    try {
      const response = await this.read<{ result: { value?: TargetDetails }; exceptionDetails?: unknown }>('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: inspectTarget.toString(),
        arguments: [{ value: includeName }],
        returnByValue: true,
      }, ctx)
      if (response.exceptionDetails || !response.result.value) throw new BrowserControlError('target_not_interactable')
      return response.result.value
    } finally { await this.cdp.send(this.tabId, 'Runtime.releaseObject', { objectId: object.objectId }, this.activeFrame?.sessionId).catch(() => {}) }
  }
  private async key(requested: string, ctx: ActionContext): Promise<void> {
    if (this.dialog) return
    const event = browserKey(requested, this.mac)
    await this.input('Input.dispatchKeyEvent', { type: event.text ? 'keyDown' : 'rawKeyDown', ...event }, ctx)
    if (!this.dialog) {
      await this.keyboardTarget(ctx)
      ctx.check()
      await this.dispatch('Input.dispatchKeyEvent', { type: 'keyUp', key: event.key, code: event.code, windowsVirtualKeyCode: event.windowsVirtualKeyCode, modifiers: event.modifiers }, ctx)
    }
  }
  private async wait(args: BrowserToolArguments, ctx: ActionContext, expectedLoader?: string): Promise<void> {
    while (Date.now() < ctx.deadline) {
      ctx.check()
      await this.page()
      // An unscoped wait follows the current main document. Explicit frame
      // handles still bind one document and must fail when it is replaced.
      this.activeFrame = this.selectFrame(typeof args.frameId === 'string' ? args.frameId : undefined)
      if (args.condition === 'url') {
        const frame = this.activeFrame
        if (frame.url.includes(String(args.value))) return
      } else {
        const expression = args.condition === 'text' ? '(document.body?.innerText || "").slice(0, 1048576)' : 'document.readyState'
        const r = await this.read<{ result: { value?: unknown }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression, returnByValue: true, contextId: await this.world(ctx) }, ctx)
        if (r.exceptionDetails) throw new BrowserControlError('page_context_changed')
        if ((!expectedLoader || this.loaderId === expectedLoader) && (args.condition === 'text' ? String(r.result.value ?? '').includes(String(args.value)) : ['interactive', 'complete'].includes(String(r.result.value)))) return
      }
      await this.tick(ctx, 150)
    }
    throw new BrowserControlError('operation_timeout')
  }
  private tick(ctx: ActionContext, milliseconds: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); ctx.signal.removeEventListener('abort', abort); reject(new BrowserControlError('cancelled')) }
      const timer = setTimeout(() => { ctx.signal.removeEventListener('abort', abort); resolve() }, milliseconds)
      ctx.signal.addEventListener('abort', abort, { once: true })
      if (ctx.signal.aborted) abort()
    })
  }
}
