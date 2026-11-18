/**
 * [INPUT]: 依赖 protocol/browser 的 URL 校验与错误；通过注入的 Cdp 读取 frame 和 DOM。
 * [OUTPUT]: 导出 Cdp、FrameTree、Frame 与 BrowserFrames，提供文档句柄、隔离上下文和目标 CDP 会话坐标。
 * [POS]: page 的 frame 基础层；统一主文档、同进程 iframe 与 OOPIF 的文档身份，默认限网页，内置宿主可注入文件校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserControlError, browserOrigin } from '@monkeyai/protocol/browser'

export interface Cdp {
  send<T = Record<string, unknown>>(tabId: number, method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>
  tab(tabId: number): Promise<{ url?: string; title?: string }>
}
export interface FrameTree { frame: { id: string; parentId?: string; url: string; loaderId?: string; securityOrigin?: string; name?: string }; childFrames?: FrameTree[] }
export interface Frame {
  id: string
  handle: string
  parentId?: string
  sessionId?: string
  url: string
  origin: string
  loaderId: string
  name: string
  contextId?: number
}

/** A frame handle refers to one committed document, not to a reusable CDP ID. */
export class BrowserFrames {
  private cdp: Cdp
  private tabId: number
  private readonly validateUrl: (url: string) => string
  private entries = new Map<string, Frame>()
  private sessions = new Map<string, string>()
  private attaching = new Set<Promise<void>>()
  private rootId = ''
  constructor(cdp: Cdp, tabId: number, validateUrl: (url: string) => string = browserOrigin) { this.validateUrl = validateUrl; this.cdp = cdp; this.tabId = tabId }
  sync(tree: FrameTree, sessionId?: string, parentId?: string): Frame {
    const raw = tree.frame, old = this.entries.get(raw.id)
    const parent = raw.parentId ?? parentId ?? old?.parentId
    let origin = ''
    try { origin = this.validateUrl(raw.url) } catch {
      // about:blank/srcdoc may inherit a non-opaque origin. Sandboxed opaque
      // documents cannot inherit permission merely by sharing a parent.
      if (['about:blank', 'about:srcdoc'].includes(raw.url)) {
        try { origin = this.validateUrl(raw.securityOrigin ?? '') } catch { /* Not authorized. */ }
      }
    }
    const changed = !old || old.loaderId !== (raw.loaderId ?? '') || old.url !== raw.url || old.origin !== origin
    const frame: Frame = { id: raw.id, handle: changed ? crypto.randomUUID() : old.handle, parentId: parent, sessionId: sessionId ?? old?.sessionId, url: raw.url, origin, loaderId: raw.loaderId ?? '', name: raw.name ?? '', contextId: changed ? undefined : old.contextId }
    this.entries.set(frame.id, frame)
    if (!sessionId && !parent) this.rootId = frame.id
    for (const child of tree.childFrames ?? []) this.sync(child, frame.sessionId, frame.id)
    return frame
  }
  invalidate(frameId?: string): void {
    for (const frame of this.entries.values()) if (!frameId || frame.id === frameId) { frame.contextId = undefined; frame.handle = crypto.randomUUID() }
  }
  remove(frameId: string): void {
    for (const frame of [...this.entries.values()]) if (frame.parentId === frameId) this.remove(frame.id)
    this.entries.delete(frameId)
  }
  detached(sessionId: string): void { const id = this.sessions.get(sessionId); if (id) this.remove(id); this.sessions.delete(sessionId) }
  async attach(sessionId: string): Promise<void> {
    const task = (async () => {
      for (const method of ['Page.enable', 'DOM.enable', 'Accessibility.enable', 'Runtime.enable']) await this.cdp.send(this.tabId, method, {}, sessionId)
      const { frameTree } = await this.cdp.send<{ frameTree: FrameTree }>(this.tabId, 'Page.getFrameTree', {}, sessionId)
      this.sessions.set(sessionId, frameTree.frame.id)
      this.sync(frameTree, sessionId)
      await this.autoAttach(sessionId)
    })()
    this.attaching.add(task)
    try { await task } finally { this.attaching.delete(task) }
  }
  async autoAttach(sessionId?: string): Promise<void> {
    await this.cdp.send(this.tabId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe', exclude: false }, { exclude: true }] }, sessionId)
  }
  async refresh(): Promise<Frame> {
    await Promise.allSettled([...this.attaching])
    const { frameTree } = await this.cdp.send<{ frameTree: FrameTree }>(this.tabId, 'Page.getFrameTree')
    const found = new Set<string>()
    const collect = (tree: FrameTree) => { found.add(tree.frame.id); for (const child of tree.childFrames ?? []) collect(child) }
    collect(frameTree)
    const root = this.sync(frameTree)
    for (const [sessionId, id] of this.sessions) {
      try {
        const { frameTree: child } = await this.cdp.send<{ frameTree: FrameTree }>(this.tabId, 'Page.getFrameTree', {}, sessionId)
        collect(child); this.sync(child, sessionId)
      } catch { this.remove(id); this.sessions.delete(sessionId) }
    }
    for (const id of this.entries.keys()) if (!found.has(id)) this.entries.delete(id)
    return root
  }
  all(): Frame[] { return [...this.entries.values()] }
  resolve(handle?: string): Frame {
    const frame = handle ? [...this.entries.values()].find(entry => entry.handle === handle) : this.entries.get(this.rootId)
    if (!frame) throw new BrowserControlError('stale_ref')
    return frame
  }
  async world(frame: Frame): Promise<number> {
    if (frame.contextId === undefined) {
      const { executionContextId } = await this.cdp.send<{ executionContextId: number }>(this.tabId, 'Page.createIsolatedWorld', { frameId: frame.id, worldName: 'monkeyai-browser' }, frame.sessionId)
      frame.contextId = executionContextId
    }
    return frame.contextId
  }
  /** 校验全部父 frame 的遮挡；输入坐标停在当前 CDP 会话的根 frame。 */
  async inputPoint(frame: Frame, point: { x: number; y: number }): Promise<{ x: number; y: number }> {
    let current = frame, result = point
    let input: { x: number; y: number } | undefined
    const seen = new Set<string>()
    while (current.parentId) {
      if (seen.has(current.id)) throw new BrowserControlError('stale_ref')
      seen.add(current.id)
      const parent = this.entries.get(current.parentId)
      if (!parent) throw new BrowserControlError('stale_ref')
      if (parent.sessionId !== frame.sessionId && !input) input = { ...result }
      const { backendNodeId } = await this.cdp.send<{ backendNodeId: number }>(this.tabId, 'DOM.getFrameOwner', { frameId: current.id }, parent.sessionId)
      await this.cdp.send(this.tabId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId }, parent.sessionId)
      const { object } = await this.cdp.send<{ object: { objectId?: string } }>(this.tabId, 'DOM.resolveNode', { backendNodeId, executionContextId: await this.world(parent) }, parent.sessionId)
      if (!object.objectId) throw new BrowserControlError('stale_ref')
      try {
        const value = await this.cdp.send<{ result: { value?: { x: number; y: number; valid: boolean } } }>(this.tabId, 'Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration: `function(x,y) { const r=this.getBoundingClientRect(), s=getComputedStyle(this), m=new DOMMatrixReadOnly(s.transform==='none'?undefined:s.transform); const sx=r.width/this.offsetWidth, sy=r.height/this.offsetHeight; x=r.left+(this.clientLeft+x)*sx; y=r.top+(this.clientTop+y)*sy; const root=this.getRootNode(), hit=root.elementFromPoint(x,y); return {x,y,valid:this.isConnected&&r.width>0&&r.height>0&&s.visibility!=='hidden'&&Number(s.opacity)>0&&Math.abs(m.b)<0.0001&&Math.abs(m.c)<0.0001&&(hit===this||this.contains(hit))}; }`,
          arguments: [{ value: result.x }, { value: result.y }], returnByValue: true,
        }, parent.sessionId)
        if (!value.result.value?.valid) throw new BrowserControlError('target_not_interactable')
        result = { x: value.result.value.x, y: value.result.value.y }
      } finally { await this.cdp.send(this.tabId, 'Runtime.releaseObject', { objectId: object.objectId }, parent.sessionId).catch(() => {}) }
      current = parent
    }
    return input ?? result
  }
}
