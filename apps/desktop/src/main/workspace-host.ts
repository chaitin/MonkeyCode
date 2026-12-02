/**
 * [INPUT]: 依赖可信工作台 IPC、设备绑定、账号生命周期、本机 runtime、平台能力与各原生宿主。
 * [OUTPUT]: 注册批注原标签只读定位及工作区原生接口并透传截图通道、诊断标识与取消信号，PPTX 校对请求只转发受支持的语言，下载与生成分离，内部能力提供执行端字体与无弹窗导出；按工作台、会话和账号释放资源，接入页签持久化并在删除会话时清理；按用户选择清空账号浏览数据。知识库原件预览按窗口和账号复核后提交给本机转换器。HTML 正文直接交给账号隔离视图。 知识库 HTML 创建只接受显式布尔脚本授权。
 * [POS]: 工作区原生能力的装配层；浏览器本地预览目录由 runtime 确认，当前页面外部打开按账号和主 frame 复核，远程窗口数据由 device-session 清理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceOwner } from './workbench-owner'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { isAccountId, isDesktopLocale, type BrowserBounds, type BrowserAction, type BrowserTarget, type SlideDeckExportRequest, type WorkspaceScope } from '@monkeyai/host-bridge'
import { addAccountChangeListener, currentAccount, isLoggedIn, profileDir, setBeforeAccountRemoval } from './accounts'
import { BrowserHost } from './browser-host'
import { BrowserAnnotationFiles } from './browser/annotations'
import { BrowserWorkspaceStore } from './browser/workspace-state'
import { MAX_KNOWLEDGE_HTML_BYTES } from './html-preview'
import { HtmlPreviewHost } from './html-preview-host'
import { OfficePreviewHost } from './office-preview-host'
import { startCacheSweep } from './office-preview-cache'
import { remoteHtmlResources, remoteOfficeSource } from './files'
import { captureMainFrame, flag, handle, integer, mainFrameAlive, record, text, trustedWorkspace, workspaceOwner } from './ipc'
import { addCapabilityProvider, captureRemoteRuntime, runtimeRequest, runtimeTarget, setSessionDeletedListener } from './runtime'
import { renderCapability } from './capabilities/render'
import { removeBrowserAccount } from './browser/setup'
import { bindEmbeddedBrowser, reportEmbeddedBrowserVisibility } from './browser/research'
import { KNOWLEDGE_ORIGINAL_MAX_BYTES, ErrorCode, isBrowserAnnotation } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { listSystemFonts } from './fonts'
import { exportSlideDeck, exportSlideDeckToWorkspace } from './pptx-export'
import { saveSlideDeck } from './file-save'
import { consumePreviewPageTurn } from './preview-page-turn'
import { clearDeviceSessions } from './device-session'
import { browserFileAction } from './browser/import-dialog'
import { trustedWindow } from './ipc'

function browserTarget(value: unknown): BrowserTarget {
  const scope = activeScope(value)
  const tabId = value && typeof value === 'object' && 'tabId' in value ? (value as { tabId?: unknown }).tabId : undefined
  if (tabId === undefined) return scope
  if (typeof tabId !== 'string' || !/^[\w-]{1,64}$/.test(tabId)) throw new Error(ErrorCode.invalidWorkspaceScope)
  return { ...scope, tabId }
}
function activeScope(value: unknown): WorkspaceScope {
  // 账号与登录态只看内存，不读文件
  const account = currentAccount()
  if (!account || !isLoggedIn(account.id)) throw new Error(ErrorCode.noActiveAccount)
  const scope = value as WorkspaceScope | null
  if (!scope || scope.accountId !== account.id || !isAccountId(scope.sessionId)) throw new Error(ErrorCode.invalidWorkspaceScope)
  return { accountId: account.id, sessionId: scope.sessionId }
}
/** 会话的工作目录由 runtime 说了算：向它要，不读它的存储 */
export async function sessionWorkspace(value: unknown): Promise<WorkspaceScope & { cwd: string }> {
  const scope = activeScope(value)
  const { cwd } = await runtimeRequest<{ cwd: string }>(M.sessionWorkspace.name, { sessionId: scope.sessionId }).catch(() => ({ cwd: '' }))
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(ErrorCode.invalidWorkspace)
  // 等回复期间可能切了账号
  if (currentAccount()?.id !== scope.accountId) throw new Error(ErrorCode.invalidWorkspaceScope)
  return { ...scope, cwd }
}

const ownerOf = (event: IpcMainInvokeEvent): WorkspaceOwner => trustedWorkspace(event)

// 参数形状在这里校验；范围与归属仍由各 host 判断，错误码沿用它们的
const scope = (value: unknown): unknown => value
const url = (value: unknown) => text(value, ErrorCode.htmlPreviewUnavailable, 2048)
const officeUrl = (value: unknown) => text(value, ErrorCode.officePreviewUnavailable, 2048)
const bounds = (value: unknown) => record(value, ErrorCode.invalidPreviewBounds) as unknown as BrowserBounds
const BROWSER_ACTIONS: BrowserAction[] = ['back', 'forward', 'reload', 'stop', 'download']

export function setupWorkspaceHost(features?: import('@monkeyai/host-bridge').HostFeatures) {
  ipcMain.removeAllListeners('workspace:browser:focus-host')
  ipcMain.on('workspace:browser:focus-host', (event) => {
    const owner = workspaceOwner(event.sender)
    if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) return
    owner.webContents.focus()
    event.returnValue = true
  })
  const pages = new BrowserWorkspaceStore(profileDir)
  const annotations = new BrowserAnnotationFiles(profileDir)
  const browser = new BrowserHost({ workspace: async scope => (await sessionWorkspace(scope)).cwd, readWorkspace: scope => pages.read(scope), saveWorkspace: (scope, state) => pages.write(scope, state), removeWorkspace: scope => pages.remove(scope), storeAnnotationCapture: (scope, capture) => { activeScope(scope); return annotations.capture(scope, capture) } }),
    previews = new HtmlPreviewHost(),
    office = new OfficePreviewHost()
  startCacheSweep()
  bindEmbeddedBrowser(browser)
  // 渲染能力：设计能力经 runtime 的 /cap 调它在隐藏窗口里截图
  const render = renderCapability({
    version: app.getVersion(),
    fonts: listSystemFonts,
    exportPptx: async (sessionId, request) => {
      const accountId = currentAccount()?.id
      if (!accountId) throw new Error(ErrorCode.noActiveAccount)
      const value = await exportSlideDeckToWorkspace((await sessionWorkspace({ accountId, sessionId })).cwd, request)
      return { ...value, workspacePath: 'presentation.pptx', ...(value.validation ? { validation: { ...value.validation, issues: value.validation.issues.slice(0, 16) } } : {}) }
    },
    accountId: () => { const account = currentAccount(); return account && isLoggedIn(account.id) ? account.id : null },
    render: (ownerId, scope, path, html, width, height, requestId, signal, backend) => previews.render(ownerId, scope, path, html, width, height, requestId, signal, backend),
  })
  void render.start().then(() => addCapabilityProvider(render)).catch(error => console.warn('[render] capability unavailable: ' + String(error)))
  const cleanup = () => {
    browser.release()
    previews.release()
    office.release()
  }
  setSessionDeletedListener((accountId, sessionId) => {
    browser.forgetSession(accountId, sessionId)
    void annotations.remove({ accountId, sessionId }).catch(error => console.warn('[browser] 批注素材清理失败:', error))
    previews.release(accountId, sessionId, undefined, true)
    office.release(accountId, sessionId, undefined, true)
  })
  app.on('before-quit', () => { cleanup(); void render.close() })
  addAccountChangeListener(() => {
    const id = currentAccount()?.id ?? null
    browser.retainAccount(id)
    previews.retainAccount(id)
    office.retainAccount(id)
  })
  // ---- 账号移除 ----
  // 先释放原生视图；勾选删除数据时再清浏览器、预览和远程窗口分区。
  setBeforeAccountRemoval(async (id, deleteData) => {
    removeBrowserAccount(id, deleteData)
    if (deleteData) {
      await previews.removeAccount(id)
      await office.removeAccount(id)
      await browser.removeAccount(id)
      await clearDeviceSessions(id)
    } else {
      previews.release(id)
      office.release(id)
      browser.release(id)
    }
  })
  handle('workspace:html-preview:create', (args): [unknown, string, string] => {
    if (typeof args[2] !== 'string') throw new Error(ErrorCode.invalidHtmlPreview)
    return [scope(args[0]), text(args[1], ErrorCode.invalidHtmlPreview, 8192), args[2]]
  }, async (event, value, path, content) => {
    const owner = ownerOf(event)
    if (runtimeTarget(event.sender)?.transport === 'relay') {
      const active = activeScope(value), binding = captureRemoteRuntime(event.sender)
      const device = { serverId: binding.target.serverId, userId: binding.target.userId, machineId: binding.target.machineId }
      const resources = remoteHtmlResources(event.sender, { ...device, sessionId: active.sessionId, path })
      const created = await previews.create(owner, { ...active, device }, path, content, resources)
      try { binding.assertCurrent(); return created }
      catch (error) { previews.revoke(owner, created); throw error }
    }
    const workspace = await sessionWorkspace(value)
    return previews.create(owner, workspace, path, content)
  })
  handle('workspace:html-preview:show', (args): [string, BrowserBounds, boolean] => [url(args[0]), bounds(args[1]), args[2] === undefined ? false : flag(args[2], ErrorCode.invalidHtmlPreview)], (event, target, area, pageTurns) => previews.show(ownerOf(event), target, area, pageTurns))
  handle('workspace:html-preview:hide', (args): [string] => [url(args[0])], (event, target) => previews.hide(ownerOf(event), target))
  handle('workspace:html-preview:capture', (args): [string] => [url(args[0])], (event, target) => previews.capture(ownerOf(event), target))
  handle('workspace:html-preview:render', (args): [unknown, string, string, number, number] => [
    scope(args[0]),
    text(args[1], ErrorCode.invalidHtmlPreview, 8192),
    text(args[2], ErrorCode.invalidHtmlPreview, 32 * 1024 * 1024),
    integer(args[3], ErrorCode.invalidPreviewBounds, 1, 16_384),
    integer(args[4], ErrorCode.invalidPreviewBounds, 1, 16_384),
  ], async (event, value, path, content, width, height) => {
    const owner = ownerOf(event), workspace = await sessionWorkspace(value)
    return previews.render(owner.id, workspace, path, content, width, height)
  })
  handle('workspace:html-preview:revoke', (args): [string] => [url(args[0])], (event, target) => {
    previews.revoke(ownerOf(event), target)
  })
  handle('knowledge:preview-html', (args) => {
    if (typeof args[1] !== 'string' || Buffer.byteLength(args[1], 'utf8') > MAX_KNOWLEDGE_HTML_BYTES) throw new Error(ErrorCode.invalidHtmlPreview)
    return [record(args[0], ErrorCode.invalidRequest), args[1], args[2] === undefined ? false : flag(args[2], ErrorCode.invalidHtmlPreview)] as const
  }, async (event, scope, content, runScripts) => {
    const owner = ownerOf(event), account = currentAccount()
    if (!account || account.server.url !== scope.serverUrl || account.user.id !== scope.userId) throw new Error(ErrorCode.deviceTargetChanged)
    const frame = captureMainFrame(event.sender)
    const url = await previews.create(owner, { accountId: account.id, runScripts }, 'document.html', content)
    if (!mainFrameAlive(event.sender, frame) || currentAccount()?.id !== account.id) {
      previews.revoke(owner, url)
      throw new Error(ErrorCode.deviceTargetChanged)
    }
    return url
  })
  handle('knowledge:preview-original', (args) => {
    const scope = record(args[0], ErrorCode.invalidRequest)
    const format = args[1], bytes = args[2]
    if (typeof format !== 'string' || !['docx', 'xlsx', 'pptx', 'pdf'].includes(format) || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > KNOWLEDGE_ORIGINAL_MAX_BYTES) throw new Error(ErrorCode.invalidRequest)
    return [scope, format, bytes] as const
  }, async (event, scope, format, bytes) => {
    const owner = ownerOf(event), account = currentAccount()
    if (!account || account.server.url !== scope.serverUrl || account.user.id !== scope.userId) throw new Error(ErrorCode.deviceTargetChanged)
    if (features?.officePreview === false) throw new Error(ErrorCode.officePreviewUnavailable)
    const frame = captureMainFrame(event.sender)
    const assertCurrent = () => {
      if (!mainFrameAlive(event.sender, frame) || currentAccount()?.id !== account.id) throw new Error(ErrorCode.deviceTargetChanged)
    }
    return office.openSource(owner, { accountId: account.id }, 'document.' + format, bytes, assertCurrent)
  })
  handle('workspace:office-preview:create', (args): [unknown, string, unknown] => [scope(args[0]), text(args[1], ErrorCode.invalidPath, 8192), args[2]], async (event, value, path, remoteLink) => {
    const owner = ownerOf(event)
    if (runtimeTarget(event.sender)?.transport === 'relay') {
      const active = activeScope(value), binding = captureRemoteRuntime(event.sender)
      const link = remoteLink as import('@monkeyai/protocol').DeviceFileLink | undefined
      if (!link || link.fileRef?.sessionId !== active.sessionId || link.fileRef.path !== path) throw new Error(ErrorCode.invalidFileLink)
      const source = await remoteOfficeSource(event.sender, link)
      binding.assertCurrent()
      const device = { serverId: binding.target.serverId, userId: binding.target.userId, machineId: binding.target.machineId }
      const created = await office.create(owner, { ...active, device }, path, source)
      try { binding.assertCurrent(); return created }
      catch (error) { office.revoke(owner, created.url); throw error }
    }
    const workspace = await sessionWorkspace(value)
    return office.create(owner, workspace, path)
  })
  handle('workspace:office-preview:show', (args): [string, BrowserBounds] => [officeUrl(args[0]), bounds(args[1])], (event, target, area) => office.show(ownerOf(event), target, area))
  handle('workspace:office-preview:hide', (args): [string] => [officeUrl(args[0])], (event, target) => office.hide(ownerOf(event), target))
  handle('workspace:office-preview:capture', (args): [string] => [officeUrl(args[0])], (event, target) => office.capture(ownerOf(event), target))
  handle('workspace:office-preview:revoke', (args): [string] => [officeUrl(args[0])], (event, target) => {
    office.revoke(ownerOf(event), target)
  })
  handle('workspace:save-pptx', (args): [unknown, string] => [scope(args[0]), text(args[1], ErrorCode.invalidPath, 255)], async (event, value, fileName) => {
    if (!fileName.toLowerCase().endsWith('.pptx')) throw new Error(ErrorCode.invalidPath)
    return saveSlideDeck(event, (await sessionWorkspace(value)).cwd, fileName)
  })
  handle('workspace:export-pptx', (args): [unknown, SlideDeckExportRequest] => {
    const request = args[1] as SlideDeckExportRequest | null
    if (!request || typeof request.manifestPath !== 'string' || typeof request.outputPath !== 'string' || typeof request.fileName !== 'string') throw new Error(ErrorCode.invalidPath)
    if (request.acceptedWarningDigest !== undefined && (typeof request.acceptedWarningDigest !== 'string' || !/^[a-f0-9]{64}$/.test(request.acceptedWarningDigest))) throw new Error(ErrorCode.pptxValidationStale)
    return [scope(args[0]), { manifestPath: request.manifestPath, outputPath: request.outputPath, fileName: request.fileName, ...(isDesktopLocale(request.language) ? { language: request.language } : {}), ...(request.saveDialog === false ? { saveDialog: false } : {}), ...(request.reuseExisting === true ? { reuseExisting: true } : {}), ...(request.acceptedWarningDigest !== undefined ? { acceptedWarningDigest: request.acceptedWarningDigest } : {}) }]
  }, async (event, value, request) => exportSlideDeck(event, (await sessionWorkspace(value)).cwd, request))
  const browserScope = async (event: IpcMainInvokeEvent, value: unknown) => {
    const owner = ownerOf(event),
      active = browserTarget(value)
    if (!browser.has(owner, active)) await sessionWorkspace(active)
    return { owner, scope: active }
  }
  handle('workspace:browser:restore', (args): [unknown] => [scope(args[0])], (event, value) => browser.restore(ownerOf(event), activeScope(value)))
  handle('workspace:browser:show', (args): [unknown, BrowserBounds, string | undefined] => [scope(args[0]), record(args[1], ErrorCode.invalidBrowserBounds) as unknown as BrowserBounds, args[2] === undefined ? undefined : text(args[2], ErrorCode.invalidBrowserUrl, 8192)], async (event, value, area, pageTurnUrl) => {
    const { owner, scope } = await browserScope(event, value)
    return browser.show(owner, scope, area, pageTurnUrl)
  })
  handle('workspace:browser:hide', (args): [unknown] => [scope(args[0])], (event, id) => {
    const owner = ownerOf(event)
    browser.hide(owner, browserTarget(id))
  })
  handle('workspace:browser:visibility-state', (args): [unknown, boolean] => [scope(args[0]), flag(args[1], ErrorCode.invalidWorkspaceScope)], (_event, value, visible) => {
    reportEmbeddedBrowserVisibility(activeScope(value), visible)
  })
  handle('workspace:browser:close', (args): [unknown] => [scope(args[0])], (event, id) => {
    const owner = ownerOf(event)
    browser.close(owner, browserTarget(id))
  })
  handle('workspace:browser:capture', (args): [unknown] => [scope(args[0])], async (event, value) => {
    const { owner, scope } = await browserScope(event, value)
    return browser.capture(owner, scope)
  })
  handle('workspace:browser:annotate', args => {
    const command = record(args[1],ErrorCode.annotationInvalid)
    const type = command.type
    if (type === 'start') {
      if (command.region !== undefined && typeof command.region !== 'boolean') throw new Error(ErrorCode.annotationInvalid)
      return [scope(args[0]), { type, region: command.region === true }] as const
    }
    if (type === 'stop') return [scope(args[0]), { type }] as const
    if (type === 'locate') return [scope(args[0]), { type, id: text(command.id,ErrorCode.annotationInvalid,80), itemId: text(command.itemId,ErrorCode.annotationInvalid,80) }] as const
    if (type === 'edit') {
      if (command.annotation !== undefined && (!isBrowserAnnotation(command.annotation) || command.annotation.id !== command.id)) throw new Error(ErrorCode.annotationInvalid)
      return [scope(args[0]), { type, id: text(command.id,ErrorCode.annotationInvalid,80), itemId: text(command.itemId,ErrorCode.annotationInvalid,80), annotation: command.annotation as import('@monkeyai/protocol').BrowserAnnotation | undefined }] as const
    }
    if (type === 'result') return [scope(args[0]), { type, requestId: text(command.requestId,ErrorCode.annotationInvalid,80), ...(command.error === undefined ? {} : { error: text(command.error,ErrorCode.annotationInvalid,1024) }) }] as const
    throw new Error(ErrorCode.annotationInvalid)
  }, async (event, value, command) => {
    const { owner, scope: target } = await browserScope(event,value)
    return browser.annotate(owner,target,command)
  })
  handle('workspace:browser:annotation-sync', args => {
    const values = args[1]
    if (!Array.isArray(values) || values.length > 8 || !values.every(isBrowserAnnotation)) throw new Error(ErrorCode.annotationInvalid)
    return [scope(args[0]),values] as [unknown, import('@monkeyai/protocol').BrowserAnnotation[]]
  }, (event,value,annotations) => browser.syncAnnotations(ownerOf(event),activeScope(value),annotations))
  handle('workspace:browser:annotation-pick', args => [scope(args[0])] as [unknown], async (event, value) => {
    const { owner, scope: target } = await browserScope(event, value)
    const capture = await browser.pickAnnotation(owner, target)
    if (!capture) return null
    activeScope(target)
    return annotations.capture(target, capture)
  })
  handle('workspace:browser:annotation-capture', args => [scope(args[0])] as [unknown], async (event, value) => {
    const { owner, scope: target } = await browserScope(event, value)
    const capture = await browser.captureAnnotation(owner, target)
    activeScope(target)
    return annotations.capture(target, capture)
  })
  handle('workspace:browser:annotation-cancel', args => [scope(args[0])] as [unknown], (event, value) => browser.cancelAnnotation(ownerOf(event), browserTarget(value)))
  handle('workspace:browser:annotation-mark', args => [scope(args[0]), args[1]] as [unknown, unknown], (event, value, annotation) => {
    const owner = ownerOf(event), target = browserTarget(value)
    if (!isBrowserAnnotation(annotation)) throw new Error(ErrorCode.annotationInvalid)
    return browser.markAnnotations(owner, target, annotation)
  })
  handle('workspace:browser:annotation-save', args => [scope(args[0]), args[1], args[2]] as [unknown, unknown, unknown], async (event, value, annotation, image) => {
    ownerOf(event)
    const target = activeScope(value)
    return annotations.save(target, annotation as import('@monkeyai/protocol').BrowserAnnotation, image as string)
  })
  handle('workspace:browser:navigate', (args): [unknown, string, number | undefined] => [scope(args[0]), text(args[1], ErrorCode.invalidBrowserUrl, 8192), args[2] === undefined ? undefined : integer(args[2], ErrorCode.invalidBrowserUrl, 0, Number.MAX_SAFE_INTEGER)], async (event, value, input, navigationId) => {
    const { owner, scope } = await browserScope(event, value)
    return browser.navigate(owner, scope, input, navigationId)
  })
  handle('workspace:browser:action', (args): [unknown, BrowserAction] => {
    if (!BROWSER_ACTIONS.includes(args[1] as BrowserAction)) throw new Error(ErrorCode.invalidBrowserAction)
    return [scope(args[0]), args[1] as BrowserAction]
  }, async (event, value, action) => {
    const { owner, scope } = await browserScope(event, value)
    return browser.action(owner, scope, action)
  })
  handle('workspace:browser:open-external', (args): [unknown, string] => [scope(args[0]), text(args[1], ErrorCode.invalidBrowserUrl, 8192)], (event, value, pageUrl) => {
    const owner = ownerOf(event), target = browserTarget(value), frame = captureMainFrame(event.sender)
    return browser.openExternal(owner, target, pageUrl, () => {
      if (!mainFrameAlive(event.sender, frame)) throw new Error(ErrorCode.invalidSender)
      activeScope(target)
    })
  })
  handle('workspace:browser:reload-document', (args): [unknown, string, string] => [scope(args[0]), text(args[1], ErrorCode.invalidBrowserUrl, 8192), text(args[2], ErrorCode.invalidBrowserUrl, 64)], (event, value, url, documentId) => browser.reloadDocument(ownerOf(event), browserTarget(value), url, documentId))
  handle('workspace:browser:chrome-profile', (): [] => [], () => features?.chromeImport === false ? { profiles: [] } : browser.chromeProfile())
  handle('workspace:browser:import-file',(args): [unknown,string,string,'passwords'|'cookies'|'use-password'] => {
    const kind=args[3]; if (kind!=='passwords' && kind!=='cookies' && kind!=='use-password') throw Error(ErrorCode.chromeImportUnavailable)
    return [scope(args[0]),text(args[1],ErrorCode.invalidBrowserUrl,8192),text(args[2],ErrorCode.invalidBrowserUrl,64),kind]
  },(event,value,url,documentId,kind)=>{
    if (features?.chromeImport===false) throw Error(ErrorCode.chromeImportUnavailable)
    const target=browserTarget(value), owner=ownerOf(event), frame=captureMainFrame(event.sender)
    return browserFileAction(kind,trustedWindow(event),profileDir(target.accountId),new URL(url).origin,()=>{
      if (!mainFrameAlive(event.sender,frame)) throw Error(ErrorCode.invalidSender)
      activeScope(target); return browser.confirmedBrowserSession(owner,target,url,documentId)
    })
  })
  handle('workspace:browser:profile-history', (args): [unknown, string, string, string] => [scope(args[0]), text(args[1], ErrorCode.invalidBrowserUrl, 8192), text(args[2], ErrorCode.chromeImportUnavailable, 64), text(args[3], ErrorCode.invalidBrowserUrl, 64)], (event, value, url, profileId, documentId) => {
    if (features?.chromeImport === false) throw new Error(ErrorCode.chromeImportUnavailable)
    const target = browserTarget(value)
    activeScope(target)
    return browser.profileHistory(ownerOf(event), target, url, profileId, documentId)
  })
  handle('workspace:browser:import-chrome-cookies', (args): [unknown, string, string, string] => [scope(args[0]), text(args[1], ErrorCode.invalidBrowserUrl, 8192), text(args[2], ErrorCode.chromeImportUnavailable, 64), text(args[3], ErrorCode.invalidBrowserUrl, 64)], (event, value, url, profileId, documentId) => {
    if (features?.chromeImport === false) throw new Error(ErrorCode.chromeImportUnavailable)
    return browser.importChromeCookies(ownerOf(event), browserTarget(value), url, profileId, documentId)
  })
  return {
    attach(owner: WorkspaceOwner) {
      const id = owner.id
      // 焦点在主页面时也统一转成翻页事件；具体设计页面负责判断当前是否为激活的幻灯片。
      owner.webContents.on('before-input-event', (_event, input) => {
        const turn = consumePreviewPageTurn(input)
        if (turn) owner.webContents.send('workspace:html-preview:turn', turn)
      })
      // 主页面重新加载（Cmd+R、开发时整页刷新）后，新页面不认识之前显示的原生视图，也没人再去藏它们：
      // 浏览器页面先藏起来等工作区再打开，预览视图的地址已经丢了，直接释放。
      owner.webContents.on('did-navigate', () => {
        browser.hideAll(id)
        previews.release(undefined, undefined, id)
        office.release(undefined, undefined, id)
      })
      owner.on('closed', () => {
        browser.release(undefined, undefined, id)
        previews.release(undefined, undefined, id)
        office.release(undefined, undefined, id)
      })
    },
  }
}
