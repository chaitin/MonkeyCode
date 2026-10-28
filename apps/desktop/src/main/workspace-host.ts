/**
 * [INPUT]: 依赖可信工作台 IPC、设备绑定、账号生命周期、本机 runtime、平台能力与各原生宿主。
 * [OUTPUT]: 注册工作区原生接口并透传截图通道、诊断标识与取消信号，PPTX 下载与生成分离；按工作台、会话和账号释放资源，按用户选择清空账号浏览数据。
 * [POS]: 工作区原生能力的装配层；运行目录由 runtime 确认，远程窗口数据由 device-session 清理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceOwner } from './workbench-owner'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { isAccountId, type BrowserBounds, type BrowserAction, type BrowserTarget, type SlideDeckExportRequest, type WorkspaceScope } from '@monkeyai/host-bridge'
import { addAccountChangeListener, currentAccount, isLoggedIn, setBeforeAccountRemoval } from './accounts'
import { BrowserHost } from './browser-host'
import { TerminalHost } from './terminal-host'
import { HtmlPreviewHost } from './html-preview-host'
import { OfficePreviewHost } from './office-preview-host'
import { startCacheSweep } from './office-preview-cache'
import { remoteHtmlResources, remoteOfficeSource } from './files'
import { flag, handle, integer, record, text, trustedWorkspace, workspaceOwner } from './ipc'
import { addCapabilityProvider, captureRemoteRuntime, runtimeRequest, runtimeTarget, setSessionDeletedListener } from './runtime'
import { renderCapability } from './capabilities/render'
import { removeBrowserAccount } from './browser/setup'
import { bindEmbeddedBrowser, reportEmbeddedBrowserVisibility } from './browser/research'
import { ErrorCode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { exportSlideDeck } from './pptx-export'
import { saveSlideDeck } from './file-save'
import { consumePreviewPageTurn } from './preview-page-turn'
import { clearDeviceSessions } from './device-session'

function browserTarget(value: unknown): BrowserTarget {
  const scope = activeScope(value)
  const tabId = value && typeof value === 'object' && 'tabId' in value ? (value as { tabId?: unknown }).tabId : undefined
  if (tabId === undefined) return scope
  if (typeof tabId !== 'string' || !/^[\w-]{1,64}$/.test(tabId)) throw new Error(ErrorCode.invalidWorkspaceScope)
  return { ...scope, tabId }
}
function activeScope(value: unknown): WorkspaceScope {
  // 终端每个按键都经过这里：账号与登录态只看内存，不读文件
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
const terminalId = (value: unknown) => text(value, ErrorCode.terminalNotFound, 128)
const size = (value: unknown) => integer(value, ErrorCode.invalidTerminalSize, 0, 10_000)
const BROWSER_ACTIONS: BrowserAction[] = ['back', 'forward', 'reload', 'stop', 'download']

export function setupWorkspaceHost(features?: import('@monkeyai/host-bridge').HostFeatures, terminalOptions?: import('../platform').DesktopPlatform['terminalOptions']) {
  ipcMain.removeAllListeners('workspace:browser:focus-host')
  ipcMain.on('workspace:browser:focus-host', (event) => {
    const owner = workspaceOwner(event.sender)
    if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) return
    owner.webContents.focus()
    event.returnValue = true
  })
  const browser = new BrowserHost(),
    terminal = new TerminalHost(undefined, terminalOptions),
    previews = new HtmlPreviewHost(),
    office = new OfficePreviewHost()
  startCacheSweep()
  bindEmbeddedBrowser(browser)
  // 渲染能力：设计能力经 runtime 的 /cap 调它在隐藏窗口里截图
  const render = renderCapability({
    version: app.getVersion(),
    accountId: () => { const account = currentAccount(); return account && isLoggedIn(account.id) ? account.id : null },
    render: (ownerId, scope, path, html, width, height, requestId, signal, backend) => previews.render(ownerId, scope, path, html, width, height, requestId, signal, backend),
  })
  void render.start().then(() => addCapabilityProvider(render)).catch(error => console.warn('[render] capability unavailable: ' + String(error)))
  const cleanup = () => {
    browser.release()
    terminal.release()
    previews.release()
    office.release()
  }
  setSessionDeletedListener((accountId, sessionId) => {
    browser.release(accountId, sessionId)
    terminal.release(accountId, sessionId)
    previews.release(accountId, sessionId, undefined, true)
    office.release(accountId, sessionId, undefined, true)
  })
  app.on('before-quit', () => { cleanup(); void render.close() })
  addAccountChangeListener(() => {
    const id = currentAccount()?.id ?? null
    browser.retainAccount(id)
    terminal.retainAccount(id)
    previews.retainAccount(id)
    office.retainAccount(id)
  })
  // ---- 账号移除 ----
  // 先释放原生视图和终端；勾选删除数据时再清浏览器、预览和远程窗口分区。
  setBeforeAccountRemoval(async (id, deleteData) => {
    removeBrowserAccount(id, deleteData)
    terminal.release(id)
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
    return [scope(args[0]), { manifestPath: request.manifestPath, outputPath: request.outputPath, fileName: request.fileName, ...(request.saveDialog === false ? { saveDialog: false } : {}), ...(request.reuseExisting === true ? { reuseExisting: true } : {}), ...(request.acceptedWarningDigest !== undefined ? { acceptedWarningDigest: request.acceptedWarningDigest } : {}) }]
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
  handle('workspace:browser:chrome-profile', (): [] => [], () => features?.chromeImport === false ? { available: false } : browser.chromeProfile())
  handle('workspace:browser:import-chrome-cookies', (args): [unknown, string] => [scope(args[0]), text(args[1], ErrorCode.invalidBrowserUrl, 8192)], async (event, value, url) => {
    const { owner, scope } = await browserScope(event, value)
    if (features?.chromeImport === false) throw new Error(ErrorCode.chromeImportUnavailable)
    return browser.importChromeCookies(owner, scope, url)
  })
  handle('workspace:terminal:open', (args): [unknown, number, number, string | undefined] => [scope(args[0]), size(args[1]), size(args[2]), args[3] === undefined ? undefined : text(args[3], ErrorCode.invalidTerminalAttachment, 128)], async (event, id, cols, rows, attachmentId) => {
    const owner = ownerOf(event),
      workspace = await sessionWorkspace(id)
    return terminal.open(
      workspace,
      owner.id,
      workspace.cwd,
      cols,
      rows,
      (value) => {
        if (!owner.isDestroyed()) owner.webContents.send('workspace:terminal:data', value)
      },
      attachmentId,
    )
  })
  handle('workspace:terminal:write', (args): [unknown, string, string] => {
    if (typeof args[2] !== 'string' || args[2].length > 65536) throw new Error(ErrorCode.invalidTerminalInput)
    return [scope(args[0]), terminalId(args[1]), args[2]]
  }, (event, value, id, data) => {
    const owner = ownerOf(event)
    terminal.write(activeScope(value), owner.id, id, data)
  })
  handle('workspace:terminal:resize', (args): [unknown, string, number, number] => [scope(args[0]), terminalId(args[1]), size(args[2]), size(args[3])], (event, value, id, cols, rows) => {
    const owner = ownerOf(event)
    terminal.resize(activeScope(value), owner.id, id, cols, rows)
  })
  // 清理操作不再读取已被删除的 meta，但仍绑定当前账号和发起请求的窗口。
  const cleanupScope = (event: IpcMainInvokeEvent, id: unknown) => {
    const owner = ownerOf(event)
    return { owner, scope: activeScope(id) }
  }
  handle('workspace:terminal:close', (args): [unknown, string] => [scope(args[0]), terminalId(args[1])], (event, sessionId, id) => {
    const { owner, scope } = cleanupScope(event, sessionId)
    terminal.close(scope, owner.id, id)
  })
  handle('workspace:terminal:detach', (args): [unknown, string, string] => [scope(args[0]), terminalId(args[1]), text(args[2], ErrorCode.invalidTerminalAttachment, 128)], (event, sessionId, id, attachmentId) => {
    const { owner, scope } = cleanupScope(event, sessionId)
    terminal.detach(scope, owner.id, id, attachmentId)
  })
  handle('workspace:terminal:acknowledge', (args): [unknown, string, number] => [scope(args[0]), terminalId(args[1]), integer(args[2], ErrorCode.invalidTerminalSequence)], (event, sessionId, id, seq) => {
    const { owner, scope } = cleanupScope(event, sessionId)
    terminal.acknowledge(scope, owner.id, id, seq)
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
      // 浏览器页面先藏起来等工作区再打开，预览视图的地址已经丢了，直接释放。终端按会话保留，不受影响。
      owner.webContents.on('did-navigate', () => {
        browser.hideAll(id)
        previews.release(undefined, undefined, id)
        office.release(undefined, undefined, id)
      })
      owner.on('closed', () => {
        browser.release(undefined, undefined, id)
        terminal.release(undefined, undefined, id)
        previews.release(undefined, undefined, id)
        office.release(undefined, undefined, id)
      })
    },
  }
}
