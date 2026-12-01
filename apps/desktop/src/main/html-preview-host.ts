/**
 * [INPUT]: 依赖工作台宿主、平台隔离视图、HTML 资源协议和快捷键转发。
 * [OUTPUT]: 导出 HtmlPreviewHost，预览跟随界面缩放，仅为可见预览采集缓存画面并在原生截图前复查状态；离屏截图使用独立分区，各截图路径限时回退，保留海报字体核验、全程超时/取消回收、独立浏览器备用截图与关联阶段诊断。 原生视口保留工具栏下方直角与底部圆角。知识库视图随窗口关闭或导航回收。 知识库使用账号独立的内存分区，限定主文档与内嵌资源，取消页面发起的下载。
 * [POS]: 主进程 HTML 预览宿主；离屏截图按目标像素尺寸输出，不透明图编码 JPEG，透明图保留 PNG。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { createPreviewTask, previewError, type PreviewTask, createPreviewTrace, type PreviewTrace } from '@monkeyai/capability-kit'
import type { WorkspaceOwner } from './workbench-owner'
import { BrowserWindow, nativeImage, session, type NativeImage, type WebContents } from 'electron'
import { desktopPlatform, type NativeView } from '../platform'
import type { BrowserBounds, WorkspaceScope } from '@monkeyai/host-bridge'
import { forwardHotkey } from './hotkeys'
import { followUiScale } from './ui-scale'
import { consumePreviewPageTurn } from './preview-page-turn'
import { HTML_PREVIEW_SCHEME, MAX_RENDER_BYTES, HtmlPreviewPages, type HtmlPreviewScope, type HtmlResourceLoader } from './html-preview'
import { ErrorCode } from '@monkeyai/protocol'
import { preparePosterFonts } from './poster-fonts'
import { loadPosterFontCss, POSTER_FONT_FAMILIES } from './poster-font-assets'
import { visuallyBlank, isTransparent } from './preview-image'

type Preview = HtmlPreviewScope & {
  owner: WorkspaceOwner
  ownerId: number
  view: NativeView
  visible: boolean
  pageTurns: boolean
}

/** 每个窗口最多保留的预览视图数；每个视图是一个独立渲染进程，页面忘记 revoke 也不能无限堆 */
export const MAX_PREVIEWS_PER_OWNER = 4
/** 截图前最多等页面加载、字体和图片就绪这么久 */
const RENDER_DEADLINE_MS = 20_000
const PARTITION_PREFIX = { workspace: 'persist:monkeyai-preview-', render: 'monkeyai-preview-render-', knowledge: 'monkeyai-knowledge-preview-' }
const CAPTURE_ATTEMPTS = 3
const RENDER_TIMEOUT_MS = 50_000
/** 每种截图路径共享一个期限，防止原生截图不返回时一直占用窗口；整体期限仍由 RENDER_TIMEOUT_MS 约束。 */
const CAPTURE_DEADLINE_MS = 5_000
/**
 * 等两帧让布局与绘制落地；合成器没有提交帧时不能一直等 rAF。
 * 帧等待结束后仍需独立约束截图调用，空白图由调用方重试或拒绝。
 */
const FRAME_WAIT_MS = 500

/** 离屏导出传入 trace 与 task 记录诊断并受整体预算约束；展示中的预览截图只有自身期限，两者都不传。 */
async function waitForFrames(contents: WebContents, trace?: PreviewTrace, task?: PreviewTask): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    const frames = () => Promise.race([
      contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))').then(() => 'frames'),
      new Promise<string>(resolve => { deadline = setTimeout(() => resolve('deadline'), FRAME_WAIT_MS) }),
    ])
    const result = await (task ? task.run(frames) : frames())
    trace?.event('animation-frames', result, { deadline_ms: FRAME_WAIT_MS })
  } finally { clearTimeout(deadline) }
}

async function captureBefore<T>(deadline: number, stage: string, operation: () => Promise<T>): Promise<T> {
  const remaining = deadline - Date.now()
  const timeout = () => new Error(ErrorCode.htmlPreviewUnavailable, { cause: new Error(`HTML capture timeout: ${stage}`) })
  if (remaining <= 0) throw timeout()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeout()), remaining) }),
    ])
  } finally { clearTimeout(timer) }
}

async function captureAtTargetSize(contents: WebContents, width: number, height: number, trace: PreviewTrace, task: PreviewTask): Promise<NativeImage> {
  const debug = contents.debugger
  let attached = false
  const detach = () => {
    if (!attached || contents.isDestroyed() || !debug.isAttached()) return
    trace.event('capture-debugger-detach', 'start')
    debug.detach()
    trace.event('capture-debugger-detach', 'done')
  }
  try {
    const deadline = Date.now() + CAPTURE_DEADLINE_MS
    if (!debug.isAttached()) {
      trace.event('capture-debugger-attach', 'start')
      debug.attach('1.3')
      trace.event('capture-debugger-attach', 'done')
      attached = true
    }
    // clip.scale 会与设备像素倍率相乘；固定为 1，让目标尺寸就是导出像素尺寸。
    await trace.step('capture-device-metrics', () => captureBefore(deadline, 'Emulation.setDeviceMetricsOverride', () => debug.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })))
    await trace.step('capture-background', () => captureBefore(deadline, 'Emulation.setDefaultBackgroundColorOverride', () => debug.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })))
    await trace.step('capture-frames', () => waitForFrames(contents, trace, task))
    const result = await trace.step('capture-screenshot', () => captureBefore(deadline, 'Page.captureScreenshot', () => debug.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    }))) as { data?: string }
    if (!result.data) throw new Error(ErrorCode.htmlPreviewUnavailable)
    return nativeImage.createFromBuffer(Buffer.from(result.data, 'base64'))
  } catch (error) {
    // 整体已超时或被取消时直接结束，不再走备用路径
    task.check()
    // 先终止挂起的调试请求，再走 Electron 自身的截图路径。
    detach()
    trace.event('capture-fallback', 'selected')
    try {
      const image = await trace.step('capture-page', () => captureBefore(Date.now() + CAPTURE_DEADLINE_MS, 'capturePage', () => contents.capturePage({ x: 0, y: 0, width, height })))
      if (image.isEmpty()) return image
      // capturePage 可能携带 Retina 表示；先解码为像素图，再归一化备用路径的输出尺寸。
      return nativeImage.createFromBuffer(image.toPNG()).resize({ width, height, quality: 'best' })
    } catch (fallbackError) {
      task.check()
      throw new Error(ErrorCode.htmlPreviewUnavailable, { cause: new AggregateError([error, fallbackError], 'HTML capture paths failed') })
    }
  } finally {
    detach()
  }
}

function renderedImageDataUrl(image: NativeImage, bitmap: Buffer): string {
  // 必须检查实际透明度，而不是只看有没有 alpha 通道；全不透明的截图也可能有 alpha 通道。
  if (isTransparent(bitmap)) return 'data:image/png;base64,' + image.toPNG().toString('base64')
  return 'data:image/jpeg;base64,' + image.toJPEG(95).toString('base64')
}

/** HTML 使用无应用 preload 的原生视图，存储分区与应用及内置浏览器都分开。 */
export class HtmlPreviewHost {
  constructor(private readonly log: (line: string) => void = console.info) {}

  private documents = new HtmlPreviewPages()
  private views = new Map<string, Preview>()
  private partitions = new Set<string>()
  private renders = new Set<{ scope: WorkspaceScope; ownerId: number; cancel(): void }>()

  private setPreviewVisible(preview: Preview, visible: boolean): void {
    const ownerFocused = preview.owner.isFocused()
    const hostFocused = ownerFocused && preview.owner.webContents.isFocused()
    const previewFocused = preview.view.webContents.isFocused()
    preview.view.setVisible(visible)
    if (ownerFocused && (hostFocused && !preview.owner.webContents.isFocused() || !visible && previewFocused)) preview.owner.webContents.focus()
  }

  private isolated(accountId: string, purpose: keyof typeof PARTITION_PREFIX = 'workspace') {
    // Electron 22 的页面缩放按 origin/session 共享；导出使用独立分区，防止预览缩放改变产物尺寸。
    const partition = PARTITION_PREFIX[purpose] + accountId
    const isolated = session.fromPartition(partition)
    if (!this.partitions.has(partition)) {
      desktopPlatform().registerPreviewProtocol(partition, HTML_PREVIEW_SCHEME, request => this.documents.response(request, accountId, purpose === 'knowledge'))
      isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      isolated.setPermissionCheckHandler(() => false)
      if (purpose === 'knowledge') {
        // ---- 只有原生宿主创建的主页面和内嵌资源可进入知识库视图 ----
        isolated.webRequest.onBeforeRequest((request, respond) => {
          const allowed = request.resourceType === 'mainFrame'
            ? request.webContentsId !== undefined && this.views.get(request.url)?.view.webContents.id === request.webContentsId
            : request.url.startsWith('data:')
          respond({ cancel: !allowed })
        })
        isolated.on('will-download', event => event.preventDefault())
      }
      this.partitions.add(partition)
    }
    return partition
  }

  /** 超过上限时淘汰该窗口最早创建且当前没有显示的视图；Map 按插入顺序迭代，最早的在前 */
  private evict(owner: WorkspaceOwner): void {
    while (true) {
      const owned = [...this.views].filter(([, preview]) => preview.owner === owner)
      if (owned.length < MAX_PREVIEWS_PER_OWNER) return
      const victim = owned.find(([, preview]) => !preview.visible) ?? owned[0]!
      this.revoke(owner, victim[0])
    }
  }

  async create(owner: WorkspaceOwner, scope: HtmlPreviewScope, path: string, content: string, resources?: HtmlResourceLoader): Promise<string> {
    this.evict(owner)
    const url = this.documents.create(owner.id, scope, path, content, undefined, resources)
    const knowledge = scope.sessionId === undefined
    const view = desktopPlatform().createView(owner.id, this.isolated(scope.accountId, knowledge ? 'knowledge' : 'workspace'))
    if (knowledge) view.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    followUiScale(view.webContents)
    const preview: Preview = { ...scope, owner, ownerId: owner.id, view, visible: false, pageTurns: false }
    this.views.set(url, preview)
    if (scope.sessionId === undefined) {
      const revoke = () => this.revoke(owner, url)
      owner.once('closed', revoke)
      owner.webContents.once('did-navigate', revoke)
      view.webContents.once('destroyed', () => {
        owner.removeListener('closed', revoke)
        owner.webContents.removeListener('did-navigate', revoke)
      })
    }
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // 预览视图是独立的渲染进程，页面的全局快捷键要由宿主转交回主窗口
    view.webContents.on('before-input-event', (event, input) => {
      const turn = preview.visible && preview.pageTurns ? consumePreviewPageTurn(input) : null
      if (turn) {
        owner.webContents.send('workspace:html-preview:turn', turn)
        // 导航会立刻替换预览；拦截 keyDown 会让 Chromium 丢失完整按键周期，后续按键不再送达。
        return
      }
      if (forwardHotkey(owner, input)) event.preventDefault()
    })
    view.webContents.on('will-navigate', event => event.preventDefault())
    desktopPlatform().protectFrames(view.webContents.id, () => false)
    view.webContents.on('will-redirect', event => event.preventDefault())
    try {
      await view.webContents.loadURL(url)
      return url
    } catch (error) {
      this.revoke(owner, url)
      throw error
    }
  }

  show(owner: WorkspaceOwner, url: string, bounds: BrowserBounds, pageTurns = false): void {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner || preview.view.webContents.isDestroyed()) throw new Error(ErrorCode.htmlPreviewUnavailable)
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width < 0 || bounds.height < 0) throw new Error(ErrorCode.invalidPreviewBounds)
    for (const other of this.views.values()) {
      if (other.owner !== owner || other === preview) continue
      this.setPreviewVisible(other, false)
      other.visible = false
    }
    const zoom = owner.webContents.getZoomFactor()
    const [width, height] = owner.getContentSize()
    const x = Math.max(0, Math.min(width, Math.round(bounds.x * zoom))), y = Math.max(0, Math.min(height, Math.round(bounds.y * zoom)))
    preview.view.setBounds({ x, y, width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))), height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom))) })
    preview.view.setBorderRadius(Math.max(0, Math.round((bounds.radius ?? 0) * zoom)), bounds.squareTop === true)
    preview.visible = bounds.width > 0 && bounds.height > 0
    preview.pageTurns = pageTurns
    this.setPreviewVisible(preview, preview.visible)
  }

  hide(owner: WorkspaceOwner, url: string): void {
    const preview = this.views.get(url)
    if (preview?.owner === owner) {
      this.setPreviewVisible(preview, false)
      preview.visible = false
    }
  }

  async capture(owner: WorkspaceOwner, url: string): Promise<string> {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner || preview.view.webContents.isDestroyed()) throw new Error(ErrorCode.htmlPreviewUnavailable)
    const contents = preview.view.webContents
    const requireVisible = () => {
      // capture 为可见预览保存缓存；Electron 22 的 Windows 隐藏窗口会停止合成，不能提交原生截图请求。
      if (!preview.visible || contents.isDestroyed() || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized()) {
        throw new Error(ErrorCode.htmlPreviewUnavailable, { cause: new Error('HTML capture requires a visible preview and owner') })
      }
    }
    requireVisible()
    return preview.view.withFrameCapture(async () => {
      const deadline = Date.now() + CAPTURE_DEADLINE_MS
      for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt++) {
        await captureBefore(deadline, 'preview.frames', () => waitForFrames(contents))
        // 等待绘制期间可能收到隐藏 IPC 或窗口最小化，原生调用前必须再次校验。
        requireVisible()
        const image = await captureBefore(deadline, 'preview.capturePage', () => contents.capturePage())
        if (!image.isEmpty()) return 'data:image/jpeg;base64,' + image.toJPEG(88).toString('base64')
      }
      throw new Error(ErrorCode.htmlPreviewUnavailable, { cause: new Error('HTML capture returned an empty image: preview.capturePage') })
    })
  }

  /** 隐藏窗口里渲染一页 HTML 并截图；ownerId 只用来归属临时文档（窗口 ID，或能力调用方的固定 ID） */
  async render(ownerId: number, scope: WorkspaceScope, path: string, content: string, width: number, height: number, requestId: string = randomUUID(), signal?: AbortSignal, backend: 'desktop' | 'browser' = 'desktop'): Promise<string> {
    const task = createPreviewTask(RENDER_TIMEOUT_MS, signal)
    const baseTrace = createPreviewTrace(requestId, 'desktop-window', this.log)
    const trace: PreviewTrace = { ...baseTrace, step: (stage, run) => baseTrace.step(stage, () => task.run(run)) }
    let dispose = () => {}
    let disposing = false
    const abort = () => {
      try { dispose() } catch { trace.event('window-cleanup', 'error') }
    }
    task.signal.addEventListener('abort', abort, { once: true })
    const running = { scope, ownerId, cancel: () => task.cancel() }
    this.renders.add(running)
    trace.event('render', 'received', { backend, width, height, html_bytes: Buffer.byteLength(content) })
    try {
      return await trace.step('render', async () => {
        if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 16_384)) throw new Error(ErrorCode.invalidPreviewBounds)
        if (backend === 'browser') {
          const { renderBrowserPreview } = await trace.step('browser-dispatch', () => import('./browser-preview'))
          return trace.step('browser-render', () => renderBrowserPreview({ content, width, height, requestId, signal: task.signal, log: this.log, fontFamilies: POSTER_FONT_FAMILIES, fontCss: loadPosterFontCss }))
        }
        trace.event('document-create', 'start')
        const url = this.documents.create(ownerId, scope, path, content, MAX_RENDER_BYTES)
        dispose = () => this.documents.revoke(ownerId, url)
        trace.event('document-create', 'done')
        trace.event('window-create', 'start')
        const renderer = new BrowserWindow({
          show: false,
          frame: false,
          useContentSize: true,
          transparent: true,
          backgroundColor: '#00000000',
          width,
          height,
          paintWhenInitiallyHidden: true,
          webPreferences: {
            partition: this.isolated(scope.accountId, 'render'),
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            offscreen: true,
            backgroundThrottling: false,
          },
        })
        dispose = () => {
          if (disposing) return
          disposing = true
          trace.event('window-cleanup', 'start')
          try { this.documents.revoke(ownerId, url) }
          finally { if (!renderer.isDestroyed()) renderer.destroy() }
          trace.event('window-cleanup', 'done')
        }
        const windowId = renderer.id, contents = renderer.webContents
        const state = () => {
          try { return { window_id: windowId, web_contents_id: contents.id, destroyed: renderer.isDestroyed(), renderer_pid: contents.isDestroyed() ? 0 : contents.getOSProcessId() } }
          catch { return { window_id: windowId, state_unavailable: true } }
        }
        trace.event('window-create', 'done', state())
        renderer.on('unresponsive', () => trace.event('window', 'unresponsive', state()))
        renderer.on('responsive', () => trace.event('window', 'responsive', state()))
        renderer.on('closed', () => {
          trace.event('window', 'closed')
          if (!disposing) task.cancel(previewError(ErrorCode.htmlPreviewUnavailable))
        })
        renderer.webContents.on('render-process-gone', (_event, details) => {
          trace.event('renderer', 'gone', { reason: details.reason, exit_code: details.exitCode })
          task.cancel(previewError(ErrorCode.htmlPreviewUnavailable))
        })
        renderer.webContents.on('did-finish-load', () => trace.event('page-load', 'finished', state()))
        renderer.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => trace.event('page-load', 'failed', { error_code: code, main_frame: mainFrame }))
        renderer.webContents.on('destroyed', () => trace.event('web-contents', 'destroyed'))
        renderer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        renderer.webContents.on('will-navigate', event => event.preventDefault())
        desktopPlatform().protectFrames(renderer.webContents.id, () => false)
        renderer.webContents.on('will-redirect', event => event.preventDefault())
        try {
          // 外链图片一直不到、字体加载不完的页面不能让窗口永远留着：到期就按当时的样子截图
          const poster = content.includes('<body data-monkeyai-poster-preview')
          let fontsChecked = !poster
          const settled = (async () => {
            await trace.step('page-load', () => renderer.loadURL(url))
            trace.event('page-load', 'metadata', state())
            if (poster) {
              await trace.step('poster-fonts', () => preparePosterFonts(renderer.webContents, POSTER_FONT_FAMILIES, loadPosterFontCss, trace))
              fontsChecked = true
            }
            await trace.step('page-assets', () => renderer.webContents.executeJavaScript(`(async () => {
              const waitImage = image => image.complete
                ? image.decode?.().catch(() => {})
                : new Promise(resolve => { image.addEventListener('load', resolve, { once: true }); image.addEventListener('error', resolve, { once: true }) })
              const waitDocument = async doc => Promise.all([
                doc.fonts ? doc.fonts.ready : true,
                ...[...doc.images].map(waitImage),
              ])
              await waitDocument(document)
              await Promise.all([...document.querySelectorAll('iframe')].map(async frame => {
                try {
                  if (!frame.contentDocument || frame.contentDocument.readyState !== 'complete') {
                    await new Promise(resolve => { frame.addEventListener('load', resolve, { once: true }); frame.addEventListener('error', resolve, { once: true }) })
                  }
                  if (frame.contentDocument) await waitDocument(frame.contentDocument)
                } catch {}
              }))
              return true
            })()`))
          })()
          let deadline: ReturnType<typeof setTimeout> | undefined
          const expired = new Promise<'expired'>(resolve => { deadline = setTimeout(() => resolve('expired'), RENDER_DEADLINE_MS) })
          try {
            if (await trace.step('page-settle', () => Promise.race([settled.then(() => 'settled' as const), expired])) === 'expired') {
              trace.event('page-settle', 'deadline', { deadline_ms: RENDER_DEADLINE_MS, fonts_checked: fontsChecked })
              if (!fontsChecked) {
                settled.catch(() => {})
                throw new Error('海报字体核验超时，不能用默认字体截图冒充已生效，请重试或更换可用字体')
              }
              console.warn(`[preview] render of ${path} did not settle within ${RENDER_DEADLINE_MS}ms; capturing as is`)
            }
          } finally { clearTimeout(deadline) }
          settled.catch(() => {})
          if (renderer.isDestroyed()) throw new Error(ErrorCode.htmlPreviewUnavailable)
          for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt++) {
            trace.event('capture-attempt', 'start', { attempt: attempt + 1, ...state() })
            await trace.step('before-capture-frames', () => waitForFrames(renderer.webContents, trace, task))
            renderer.webContents.invalidate()
            const image = await trace.step('capture-image', () => captureAtTargetSize(renderer.webContents, width, height, trace, task))
            trace.event('capture-image', 'metadata', { attempt: attempt + 1, empty: image.isEmpty(), ...image.getSize() })
            if (!image.isEmpty()) {
              const bitmap = image.toBitmap()
              const blank = visuallyBlank(image.getSize().width, image.getSize().height, bitmap)
              trace.event('blank-check', 'done', { attempt: attempt + 1, blank })
              if (!blank) return trace.step('encode-image', () => renderedImageDataUrl(image, bitmap))
            }
            if (attempt + 1 < CAPTURE_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)))
          }
          throw new Error(ErrorCode.htmlPreviewUnavailable)
        } finally { dispose() }
      })
    } finally {
      try { dispose() }
      finally {
        task.signal.removeEventListener('abort', abort)
        this.renders.delete(running)
        task.cancel()
        task.close()
        trace.close()
      }
    }
  }

  revoke(owner: WorkspaceOwner, url: string): void {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner) return
    this.views.delete(url)
    this.documents.revoke(preview.ownerId, url)
    preview.view.dispose()
  }

  release(accountId?: string, sessionId?: string, ownerId?: number, localOnly = false): void {
    for (const render of this.renders) {
      if (localOnly && render.scope.device) continue
      if ((accountId === undefined || render.scope.accountId === accountId) && (sessionId === undefined || render.scope.sessionId === sessionId) && (ownerId === undefined || render.ownerId === ownerId)) render.cancel()
    }
    for (const [url, preview] of this.views) {
      if (localOnly && preview.device) continue
      if ((accountId !== undefined && preview.accountId !== accountId) || (sessionId !== undefined && preview.sessionId !== sessionId) || (ownerId !== undefined && preview.ownerId !== ownerId)) continue
      this.revoke(preview.owner, url)
    }
  }

  retainAccount(accountId: string | null): void {
    for (const render of this.renders) if (render.scope.accountId !== accountId) render.cancel()
    for (const [url, preview] of this.views) if (preview.accountId !== accountId) this.revoke(preview.owner, url)
  }

  async removeAccount(accountId: string): Promise<void> {
    this.release(accountId)
    const targets = [this.isolated(accountId)]
    const knowledge = PARTITION_PREFIX.knowledge + accountId
    if (this.partitions.has(knowledge)) targets.push(knowledge)
    await Promise.all(targets.map(partition => {
      const isolated = session.fromPartition(partition)
      return Promise.all([isolated.clearStorageData(), isolated.clearCache(), isolated.closeAllConnections()])
    }))
  }
}
