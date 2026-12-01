/**
 * [INPUT]: 依赖工作台宿主、本机文件、账号原件或获准远程源、设备偏好、Office 转换服务和平台隔离视图。
 * [OUTPUT]: 提供跟随设备语言与界面缩放的 Office 预览。切换语言时复用当前文件、转换会话和视图。知识库原件直接从内存提交，随窗口重载、关闭或用户收起释放视图。
 * [POS]: 桌面文档预览宿主；从工作区读取获准文件，在本机服务转换并展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import * as http from 'node:http'
import * as https from 'node:https'
import { basename, extname, join } from 'node:path'
import type { WorkspaceOwner } from './workbench-owner'
import { app, nativeTheme, session } from 'electron'
import { desktopPlatform, type NativeView } from '../platform'
import { isDesktopLocale, type BrowserBounds, type DesktopLocale, type WorkspaceScope } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { runtimeRequest } from './runtime'
import { forwardHotkey } from './hotkeys'
import { followUiScale } from './ui-scale'
import { onPrefsChanged, readPrefs } from './prefs'
import { cacheGet, cachePut, cacheRemoveAccount, officeCacheKey } from './office-preview-cache'
import { ensureOfficePreview, officePreviewEndpoint } from './office-preview-server'

// office 预览视图（design §7 §8 §11）：create 先向 runtime 要文件指纹，超过上限或不存在直接失败；
// 源字节按账号、设备、会话、路径和指纹缓存；远程读取不调用本机 runtime（命中仍会重传重转）。
// 随后按预生成 id 拼出预览页地址，后台流式 POST 原始字节给本地预览服务，页面立即加载并等 SSE 转好。
// 视图隔离复用 html-preview-host 的姿势：独立分区、拒绝权限、跨 origin 导航拦截。

export const MAX_OFFICE_PREVIEW_BYTES = 200 * 1024 * 1024
export const MAX_OFFICE_PREVIEWS_PER_OWNER = 4

interface StatInfo {
  path: string
  exists: boolean
  size?: number
  mtimeMs?: number
}

/** 只能由 main 在验证窗口、目标和链接后构造；函数不进入 IPC。 */
export interface OfficePreviewSource {
  size: number
  fingerprint: string
  download(destination: string): Promise<void>
  assertCurrent(): void
}

interface Preview extends Omit<WorkspaceScope, 'sessionId'> {
  sessionId?: string
  owner: WorkspaceOwner
  ownerId: number
  id: string
  view: NativeView
  visible: boolean
}

/** 一次后台上传的句柄；revoke 时据此中止还在飞行的 POST 与读流 */
interface Upload {
  controller: AbortController
  request?: http.ClientRequest
  source?: ReturnType<typeof createReadStream>
}

function clientFor(url: URL): typeof http {
  return url.protocol === 'https:' ? (https as unknown as typeof http) : http
}

// 应用主题通过 nativeTheme 落成 prefers-color-scheme，但已加载的视图（尤其是沙箱 iframe）
// 不保证实时重算。这里用 CDP Emulation.setEmulatedMedia 显式把当前主题推给预览视图，
// 主题变化时重设，页面内的 @media (prefers-color-scheme: dark) 因此立即跟随。
function applyColorScheme(view: NativeView): void {
  const wc = view.webContents
  if (!wc || wc.isDestroyed()) return
  const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  try {
    const dbg = wc.debugger
    if (!dbg) return
    if (!dbg.isAttached()) dbg.attach('1.3')
    void dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
  } catch {
    // debugger 不可用时退回 nativeTheme 的默认行为
  }
}

/** 从 runtime 的 /files 地址流式下载到临时文件 */
function downloadToFile(source: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const target = new URL(source)
    const request = clientFor(target).get(target, response => {
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(ErrorCode.previewHttpUnavailable))
        return
      }
      const out = createWriteStream(dest)
      response.pipe(out)
      out.on('finish', () => out.close(() => resolve()))
      out.on('error', reject)
      response.on('error', reject)
    })
    request.on('error', reject)
  })
}

/** 后台把源字节 POST 给预览服务；失败按无事发生处理（页面会用 SSE 报错）。upload 上的句柄可被 revoke 中止 */
function streamPostToPreview(baseUrl: string, token: string, id: string, file: string | Uint8Array, filename: string, upload: Upload): Promise<void> {
  return new Promise(resolve => {
    const target = new URL(`${baseUrl}/p/${id}?t=${encodeURIComponent(token)}`)
    let done = false
    const finish = () => { if (!done) { done = true; resolve() } }
    // 文件名可能含非 ASCII（中文等）：HTTP header 只能是 ASCII，必须百分号编码，服务端再解码。
    // Content-Length 让服务端算出上传百分比，供预览页显示读取进度。
    const headers: Record<string, string> = { 'x-filename': encodeURIComponent(filename), 'content-type': 'application/octet-stream' }
    try { headers['content-length'] = String(typeof file === 'string' ? statSync(file).size : file.byteLength) } catch { /* 读不到大小就让服务端按不确定进度处理 */ }
    const request = clientFor(target).request(target, { method: 'POST', headers }, response => {
      console.warn(`[office-preview] upload ${id} status=${response.statusCode}`)
      response.resume()
    })
    upload.request = request
    upload.controller.signal.addEventListener('abort', () => { console.warn(`[office-preview] upload ${id} aborted`); upload.source?.destroy(); request.destroy() }, { once: true })
    request.on('error', error => { console.warn(`[office-preview] upload ${id} error ${error.message}`); finish() })
    request.on('close', () => { console.warn(`[office-preview] upload ${id} closed`); finish() })
    if (typeof file !== 'string') {
      request.end(file)
      return
    }
    const source = createReadStream(file)
    upload.source = source
    source.on('error', error => { console.warn(`[office-preview] upload ${id} source error ${error.message}`); request.destroy(); finish() })
    source.pipe(request)
  })
}

/** 显式释放 server 会话；best-effort，失败不影响本地视图清理 */
function releaseSession(baseUrl: string, token: string, id: string): Promise<void> {
  return new Promise(resolve => {
    const target = new URL(`${baseUrl}/p/${id}?t=${encodeURIComponent(token)}`)
    const request = clientFor(target).request(target, { method: 'DELETE' }, response => { response.resume(); resolve() })
    request.on('error', resolve)
    request.end()
  })
}

/** office 预览视图与 create 流程；与 HtmlPreviewHost 同构，但 create 返回预览页地址而非自建来源 */
export class OfficePreviewHost {
  private views = new Map<string, Preview>()
  private partitions = new Set<string>()
  private uploads = new Map<string, Upload>()

  private setPreviewVisible(preview: Preview, visible: boolean): void {
    const ownerFocused = preview.owner.isFocused()
    const hostFocused = ownerFocused && preview.owner.webContents.isFocused()
    const previewFocused = preview.view.webContents.isFocused()
    preview.view.setVisible(visible)
    if (ownerFocused && (hostFocused && !preview.owner.webContents.isFocused() || !visible && previewFocused)) preview.owner.webContents.focus()
  }

  constructor() {
    // 主题变化时把所有在用预览视图切过去（页面已加载，需要显式重设）
    nativeTheme.on('updated', () => { for (const preview of this.views.values()) applyColorScheme(preview.view) })
  }

  private isolated(accountId: string) {
    const partition = 'persist:monkeyai-office-' + accountId
    const isolated = session.fromPartition(partition)
    if (!this.partitions.has(partition)) {
      isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      isolated.setPermissionCheckHandler(() => false)
      this.partitions.add(partition)
    }
    return partition
  }

  /** 超过上限时淘汰该窗口最早创建且当前没有显示的视图；Map 按插入顺序迭代，最早的在前 */
  private evict(owner: WorkspaceOwner): void {
    while (true) {
      const owned = [...this.views].filter(([, preview]) => preview.owner === owner)
      if (owned.length < MAX_OFFICE_PREVIEWS_PER_OWNER) return
      const victim = owned.find(([, preview]) => !preview.visible) ?? owned[0]!
      this.revoke(owner, victim[0])
    }
  }

  private allowed(origin: string, target: string | undefined): boolean {
    if (!target) return false
    try { return new URL(target).origin === origin } catch { return false }
  }

  async create(owner: WorkspaceOwner, scope: WorkspaceScope, path: string, remoteSource?: OfficePreviewSource): Promise<{ id: string; url: string }> {
    if (scope.device && !remoteSource) throw new Error(ErrorCode.remoteFilesUnavailable)
    remoteSource?.assertCurrent()
    const stat = remoteSource ? { exists: true, size: remoteSource.size, mtimeMs: 0 } : await runtimeRequest<StatInfo>(M.workspaceStat.name, { sessionId: scope.sessionId, path })
    if (!stat?.exists) throw new Error(ErrorCode.invalidPath)
    if ((stat.size ?? 0) > MAX_OFFICE_PREVIEW_BYTES) throw new Error(ErrorCode.previewTooLarge)
    const fingerprint = remoteSource?.fingerprint ?? `${stat.size}:${stat.mtimeMs}`
    const cacheKey = officeCacheKey(scope, path)
    let source = cacheGet(cacheKey, fingerprint)
    const cached = Boolean(source)
    if (!source) {
      source = join(app.getPath('temp'), `monkeyai-office-${randomUUID()}${extname(path)}`)
      try {
        if (remoteSource) await remoteSource.download(source)
        else {
          const { url } = await runtimeRequest<{ url: string }>(M.workspaceLink.name, { sessionId: scope.sessionId, path })
          await downloadToFile(url, source)
        }
        remoteSource?.assertCurrent()
        cachePut(cacheKey, fingerprint, source)
      } catch (error) { await rm(source, { force: true }).catch(() => {}); throw error }
    }
    if (!app.isPackaged) console.log(`[office-preview] source ${cached ? 'cache' : 'download'} size=${stat.size} → ${source}`)
    return this.openSource(owner, scope, path, source, () => remoteSource?.assertCurrent())
  }

  async openSource(owner: WorkspaceOwner, scope: Pick<Preview, 'accountId' | 'sessionId' | 'device'>, path: string, source: string | Uint8Array, assertCurrent: () => void) {
    const { baseUrl, token } = await ensureOfficePreview()
    assertCurrent()
    this.evict(owner)
    const id = randomUUID().replace(/-/g, '')
    const url = `${baseUrl}/p/${id}?t=${token}`
    // 开发版打一行预览页地址：端口与 token 固定，可直接在浏览器里打开调试
    if (!app.isPackaged) console.log(`[office-preview] ${url}`)
    const origin = new URL(baseUrl).origin
    const view = desktopPlatform().createView(owner.id, this.isolated(scope.accountId))
    followUiScale(view.webContents)
    const contents = view.webContents
    const currentLocale = () => {
      const { locale } = readPrefs()
      return isDesktopLocale(locale) ? locale : 'zh-CN'
    }
    const applyLocale = (locale: DesktopLocale) => {
      if (contents.isDestroyed() || contents.getURL().split('#')[0] !== url) return
      const tag = JSON.stringify(locale)
      void contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('monkeyai:preview-locale', { detail: ${tag} }))`).catch(() => {})
    }
    const unsubscribe = onPrefsChanged((_next, patch) => { if (isDesktopLocale(patch.locale)) applyLocale(patch.locale) })
    contents.on('did-finish-load', () => applyLocale(currentLocale()))
    contents.once('destroyed', unsubscribe)
    const preview: Preview = { ...scope, owner, ownerId: owner.id, id, view, visible: false }
    this.views.set(url, preview)
    if (!scope.sessionId) {
      // 知识库窗口独立于工作区，重载或关闭时释放其转换会话。
      const revoke = () => this.revoke(owner, url)
      owner.once('closed', revoke)
      owner.webContents.once('did-navigate', revoke)
      contents.once('destroyed', () => {
        owner.removeListener('closed', revoke)
        owner.webContents.removeListener('did-navigate', revoke)
      })
    }
    applyColorScheme(view)
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('before-input-event', (event, input) => { if (forwardHotkey(owner, input)) event.preventDefault() })
    view.webContents.on('will-navigate', (event, target) => { if (!this.allowed(origin, target)) event.preventDefault() })
    desktopPlatform().protectFrames(view.webContents.id, target => this.allowed(origin, target))
    view.webContents.on('will-redirect', (event, target) => { if (!this.allowed(origin, target)) event.preventDefault() })
    const upload: Upload = { controller: new AbortController() }
    this.uploads.set(id, upload)
    void streamPostToPreview(baseUrl, token, id, source, basename(path), upload).catch(() => {}).finally(() => {
      if (this.uploads.get(id) === upload) this.uploads.delete(id)
    })
    try {
      await contents.loadURL(url + '#' + currentLocale())
      assertCurrent()
      return { id, url }
    } catch (error) {
      this.revoke(owner, url)
      throw error
    }
  }

  show(owner: WorkspaceOwner, url: string, bounds: BrowserBounds): void {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner || preview.view.webContents.isDestroyed()) throw new Error(ErrorCode.officePreviewUnavailable)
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
    if (!preview || preview.owner !== owner || preview.view.webContents.isDestroyed()) throw new Error(ErrorCode.officePreviewUnavailable)
    const image = await preview.view.webContents.capturePage()
    if (image.isEmpty()) throw new Error(ErrorCode.officePreviewUnavailable)
    return 'data:image/jpeg;base64,' + image.toJPEG(88).toString('base64')
  }

  revoke(owner: WorkspaceOwner, url: string): void {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner) return
    this.views.delete(url)
    // 先中断后台上传：POST 可能还在往已经不要的会话里写字节。
    const upload = this.uploads.get(preview.id)
    if (upload) {
      this.uploads.delete(preview.id)
      upload.controller.abort()
      upload.source?.destroy()
      upload.request?.destroy()
    }
    preview.view.dispose()
    const endpoint = officePreviewEndpoint()
    if (endpoint) void releaseSession(endpoint.baseUrl, endpoint.token, preview.id)
  }

  release(accountId?: string, sessionId?: string, ownerId?: number, localOnly = false): void {
    for (const [url, preview] of this.views) {
      if (localOnly && preview.device) continue
      if ((accountId !== undefined && preview.accountId !== accountId) || (sessionId !== undefined && preview.sessionId !== sessionId) || (ownerId !== undefined && preview.ownerId !== ownerId)) continue
      this.revoke(preview.owner, url)
    }
  }

  retainAccount(accountId: string | null): void {
    for (const [url, preview] of this.views) if (preview.accountId !== accountId) this.revoke(preview.owner, url)
  }

  async removeAccount(accountId: string): Promise<void> {
    this.release(accountId)
    cacheRemoveAccount(accountId)
    const isolated = session.fromPartition(this.isolated(accountId))
    await Promise.all([isolated.clearStorageData(), isolated.clearCache(), isolated.closeAllConnections()])
  }
}
