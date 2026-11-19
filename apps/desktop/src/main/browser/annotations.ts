/**
 * [INPUT]: 依赖共享调试租约、可见原生页面和按账号隔离的本机素材目录。
 * [OUTPUT]: 原生无副作用点选、不等待外部资源的固定 PNG 捕获及不可变批注附件保存；元素信息仅取有界摘要，不读取整页或表单值。
 * [POS]: 批注宿主边界；用户正文从不注入网页，底图不进入模型附件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { nativeImage, type WebContents } from 'electron'
import type { BrowserAnnotationCapture, WorkspaceScope, FileAttachment } from '@monkeyai/host-bridge'
import { ErrorCode, BROWSER_ANNOTATION_LIMITS as LIMITS, isBrowserAnnotation, isBrowserAnnotationTarget, type BrowserAnnotation, type BrowserAnnotationRect } from '@monkeyai/protocol'
import { browserDebugger } from './debugger-session'
import { annotationTarget, annotationWithoutVisuals } from './annotation-runtime'

const pickers = new WeakMap<WebContents, () => void>()
const documentTokens = new WeakMap<WebContents, { id: string }>()
const captureAnchors = new WeakMap<WebContents, Map<string, { document: string; anchor: string }>>()
export function annotationCaptureAnchor(contents: WebContents, id: string, point?: { x: number; y: number }): string | undefined {
  const value = captureAnchors.get(contents)?.get(id + ':' + JSON.stringify(point ?? null))
  return value?.document === documentToken(contents) ? value.anchor : undefined
}
function documentToken(contents: WebContents) {
  let token = documentTokens.get(contents)
  if (!token) {
    token = { id: randomUUID() }; documentTokens.set(contents, token)
    const current = token
    contents.on('did-start-navigation', (event: { isMainFrame?: boolean; isSameDocument?: boolean; isInPlace?: boolean }, _url?: string, inPlace?: boolean, mainFrame?: boolean) => {
      if ((event.isMainFrame ?? mainFrame) && !(event.isSameDocument ?? event.isInPlace ?? inPlace)) current.id = randomUUID()
    })
  }
  return token.id
}
export function cancelBrowserAnnotation(contents: WebContents): void { pickers.get(contents)?.() }
export async function captureBrowserAnnotation(contents: WebContents, rect: BrowserAnnotationRect = { x: 0, y: 0, width: 1, height: 1 }, point?: { x: number; y: number }, anchor?: string, debuggerSend?: WebContents['debugger']['sendCommand']): Promise<BrowserAnnotationCapture> {
  return annotationWithoutVisuals(contents, async runtime => {
    // 人工批注已经独占调试连接，沿用该租约而不是与自己争抢。
    const release = runtime || debuggerSend ? undefined : browserDebugger(contents)
    try {
      const token = documentToken(contents), url = contents.getURL(), title = contents.getTitle()
      const send = debuggerSend ?? ((method: string, params: Record<string, unknown> = {}) => contents.debugger.sendCommand(method,params))
      const { frameTree } = await send('Page.getFrameTree') as { frameTree: { frame: { id: string } } }
      const { executionContextId } = await send('Page.createIsolatedWorld',{ frameId: frameTree.frame.id, worldName: 'monkeyai-annotation-capture' }) as { executionContextId: number }
      // executeJavaScript 系列会等待 load；CDP 只读几何允许图片等资源仍在加载。
      const readGeometry = async () => {
        const value = await send('Runtime.evaluate',{ contextId: executionContextId, expression: 'JSON.stringify([scrollX,scrollY,innerWidth,innerHeight,devicePixelRatio])', returnByValue: true })
        if (value.exceptionDetails || typeof value.result?.value !== 'string') throw new Error(ErrorCode.annotationCaptureChanged)
        return value.result.value as string
      }
      const geometry = await readGeometry()
      const image = await contents.capturePage()
      const after = await readGeometry()
      if (geometry !== after || contents.isDestroyed() || contents.getURL() !== url || documentToken(contents) !== token || image.isEmpty()) throw new Error(ErrorCode.annotationCaptureChanged)
      const { width, height } = image.getSize(), bytes = image.toPNG()
      if (!width || !height || width * height > LIMITS.pixels || Math.max(width, height) > LIMITS.edge || bytes.length > LIMITS.bytes) throw new Error(ErrorCode.annotationCaptureTooLarge)
      const id = createHash('sha256').update(token + String(geometry)).update(bytes).digest('hex')
      if (anchor) {
        let anchors = captureAnchors.get(contents)
        if (!anchors) { anchors = new Map(); captureAnchors.set(contents, anchors) }
        // 只保留当前文档的有限定位线索；不把 DOM 引用写进附件。
        for (const [key, value] of anchors) if (value.document !== token) anchors.delete(key)
        anchors.set(id + ':' + JSON.stringify(point ?? null), { document: token, anchor })
        while (anchors.size > 64) anchors.delete(anchors.keys().next().value!)
      }
      return { id, dataUrl: 'data:image/png;base64,' + bytes.toString('base64'), baseUri: '', url, title: title.slice(0, 1024), capturedAt: Date.now(), width, height, rect, ...(point ? { point } : {}), target: { kind: 'region' } }
    } finally { release?.() }
  })
}
export function pickBrowserAnnotation(contents: WebContents): Promise<BrowserAnnotationCapture | null> {
  cancelBrowserAnnotation(contents)
  const release = browserDebugger(contents, true)
  return new Promise((resolvePick, reject) => {
    let finished = false, selecting = false
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => sessionId ? contents.debugger.sendCommand(method, params, sessionId) : contents.debugger.sendCommand(method, params)
    const sessions = new Set<string>()
    const cleanup = async () => {
      contents.debugger.removeListener('message', onMessage)
      contents.debugger.removeListener('detach', cancel)
      contents.removeListener('before-input-event', onKey)
      contents.removeListener('did-start-navigation', cancelNavigation)
      contents.removeListener('destroyed', cancel)
      if (pickers.get(contents) === cancel) pickers.delete(contents)
      if (!contents.isDestroyed()) {
        await Promise.allSettled([undefined, ...sessions].map(sessionId => send('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} }, sessionId)))
        await send('Overlay.hideHighlight').catch(() => {})
      }
      release()
    }
    const finish = async (capture?: BrowserAnnotationCapture, error?: unknown) => {
      if (finished) return
      finished = true
      await cleanup()
      if (error) reject(error)
      else resolvePick(capture ?? null)
    }
    function cancel() { void finish() }
    function cancelNavigation(event: { isMainFrame?: boolean }, _url?: string, _inPlace?: boolean, mainFrame?: boolean) { if (event.isMainFrame ?? mainFrame) cancel() }
    function onKey(event: { preventDefault(): void }, input: { key: string; type: string }) {
      if (input.key === 'Escape' && input.type === 'keyDown') { event.preventDefault(); cancel() }
    }
    async function enable(sessionId?: string) {
      await send('DOM.enable', {}, sessionId)
      if (finished) return
      await send('Overlay.enable', {}, sessionId)
      if (finished) return
      await send('Overlay.setInspectMode', { mode: 'searchForNode', highlightConfig: { showInfo: false, contentColor: { r: 247, g: 91, b: 55, a: 0.12 }, borderColor: { r: 247, g: 91, b: 55, a: 1 } } }, sessionId)
      if (finished) await send('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} }, sessionId).catch(() => {})
    }
    function onMessage(_event: unknown, method: string, params: { backendNodeId?: number; sessionId?: string; targetInfo?: { type?: string } }, sessionId?: string) {
      if (finished) return
      if (method === 'Target.attachedToTarget' && params.targetInfo?.type === 'iframe' && params.sessionId) {
        sessions.add(params.sessionId)
        // 跨进程页面无法获得可靠根视口坐标时明确转区域批注，不发送错误坐标。
        void enable(params.sessionId).catch(() => {})
      }
      if (method !== 'Overlay.inspectNodeRequested' || selecting || !params.backendNodeId) return
      selecting = true
      void (async () => {
        if (sessionId) throw new Error(ErrorCode.annotationUseRegion)
        const model = await send('DOM.getBoxModel', { backendNodeId: params.backendNodeId }, sessionId) as { model: { border: number[] } }
        const metrics = await send('Page.getLayoutMetrics') as { cssVisualViewport?: { clientWidth: number; clientHeight: number }; visualViewport: { clientWidth: number; clientHeight: number } }
        const view = metrics.cssVisualViewport ?? metrics.visualViewport, quad = model.model.border
        const xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]]
        const x = Math.max(0, Math.min(...xs) / view.clientWidth), y = Math.max(0, Math.min(...ys) / view.clientHeight)
        const right = Math.min(1, Math.max(...xs) / view.clientWidth), bottom = Math.min(1, Math.max(...ys) / view.clientHeight)
        if (right <= x || bottom <= y) throw new Error(ErrorCode.annotationUseRegion)
        await send('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} })
        await send('Overlay.hideHighlight')
        const { frameTree } = await send('Page.getFrameTree')
        const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'monkeyai-annotation-target' })
        const { object } = await send('DOM.resolveNode', { backendNodeId: params.backendNodeId, executionContextId })
        let target
        try {
          const result = await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function(){return (' + annotationTarget.toString() + ')(this,' + JSON.stringify(LIMITS.target) + ')}', returnByValue: true })
          if (result.exceptionDetails) throw new Error(ErrorCode.annotationUseRegion)
          target = result.result?.value
          if (target !== undefined && !isBrowserAnnotationTarget(target)) throw new Error(ErrorCode.annotationUseRegion)
        } finally { await send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}) }
        const capture = { ...await captureBrowserAnnotation(contents, { x, y, width: right - x, height: bottom - y }, undefined, undefined, send), target }
        await finish(capture)
      })().catch(error => { void finish(undefined, error) })
    }
    pickers.set(contents, cancel)
    contents.debugger.on('message', onMessage)
    contents.debugger.on('detach', cancel)
    contents.on('before-input-event', onKey)
    contents.on('did-start-navigation', cancelNavigation)
    contents.on('destroyed', cancel)
    void enable().catch(error => { void finish(undefined, error) })
  })
}

export class BrowserAnnotationFiles {
  private writes = new Map<string, Promise<unknown>>()
  constructor(private readonly directory: (accountId: string) => string) {}
  private root(scope: WorkspaceScope): string { return join(this.directory(scope.accountId), 'browser-annotations', scope.sessionId) }
  private png(dataUrl: string): Buffer {
    if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(LIMITS.bytes * 4 / 3) + 64 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(dataUrl)) throw new Error(ErrorCode.annotationInvalidImage)
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
    if (bytes.length < 24 || bytes.length > LIMITS.bytes || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(ErrorCode.annotationInvalidImage)
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
    if (!width || !height || width * height > LIMITS.pixels || Math.max(width, height) > LIMITS.edge) throw new Error(ErrorCode.annotationCaptureTooLarge)
    return bytes
  }
  private async write(scope: WorkspaceScope, name: string, bytes: Buffer): Promise<string> {
    const root = this.root(scope)
    const previous = this.writes.get(root) ?? Promise.resolve()
    const operation = previous.catch(() => {}).then(() => this.writeFile(root, name, bytes))
    this.writes.set(root, operation)
    try { return await operation } finally { if (this.writes.get(root) === operation) this.writes.delete(root) }
  }
  private async writeFile(root: string, name: string, bytes: Buffer): Promise<string> {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const path = join(root, name)
    const existing = await lstat(path).catch(() => null)
    if (existing) {
      if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== bytes.length || !(await readFile(path)).equals(bytes)) throw new Error(ErrorCode.annotationInvalidImage)
      return pathToFileURL(path).href
    }
    const usage = await Promise.all((await readdir(root)).map(name => stat(join(root, name)).then(info => info.size)))
    if (usage.reduce((a, b) => a + b, 0) + bytes.length > 256 * 1024 * 1024) throw new Error(ErrorCode.annotationStorageFull)
    const temporary = join(root, randomUUID() + '.tmp')
    const file = await open(temporary, 'wx', 0o600)
    try {
      try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
      await rename(temporary, path)
    } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error }
    return pathToFileURL(path).href
  }
  async remove(scope: WorkspaceScope): Promise<void> {
    const root = this.root(scope)
    await this.writes.get(root)?.catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
  async capture(scope: WorkspaceScope, capture: BrowserAnnotationCapture): Promise<BrowserAnnotationCapture> {
    const bytes = this.png(capture.dataUrl)
    const baseUri = await this.write(scope, createHash('sha256').update(bytes).digest('hex') + '-base.png', bytes)
    return { ...capture, baseUri }
  }
  async save(scope: WorkspaceScope, annotation: BrowserAnnotation, image: string): Promise<FileAttachment> {
    if (!isBrowserAnnotation(annotation) || !annotation.baseUri) throw new Error(ErrorCode.annotationInvalid)
    const path = fileURLToPath(annotation.baseUri)
    if (dirname(resolve(path)) !== resolve(this.root(scope)) || !path.endsWith('-base.png')) throw new Error(ErrorCode.annotationInvalid)
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > LIMITS.bytes || await realpath(path) !== join(await realpath(this.root(scope)), basename(path))) throw new Error(ErrorCode.annotationInvalidImage)
    const base = nativeImage.createFromBuffer(await readFile(path)), bytes = this.png(image), marked = nativeImage.createFromBuffer(bytes)
    const size = marked.getSize(), baseSize = base.getSize()
    if (marked.isEmpty() || base.isEmpty() || size.width !== annotation.width || size.height !== annotation.height || baseSize.width !== size.width || baseSize.height !== size.height) throw new Error(ErrorCode.annotationInvalidImage)
    return { name: '网页批注-' + annotation.items.length + '.png', uri: await this.write(scope, createHash('sha256').update(bytes).digest('hex') + '.png', bytes), size: bytes.length, browserAnnotation: annotation }
  }
}
