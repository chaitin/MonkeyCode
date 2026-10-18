/**
 * [INPUT]: 依赖现代 Electron 的视图、导航、协议与网络 API，以及 MONKEYAI_CONPTY_DLL 回退开关。
 * [OUTPUT]: 提供 modernPlatform，按逻辑工作台归属组合页面与原生预览；Windows 终端默认用 node-pty 自带的 ConPTY。
 * [POS]: 现代桌面适配器；工作台整体移动且保留主 frame；后台浏览器摘下以保留宿主焦点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, View, WebContentsView, net, protocol, session, webContents } from 'electron'
import type { DesktopPlatform, NativeView, NativeWorkbench } from './index'
import { preventPreviewNavigation } from './frame-navigation'

const workbenches = new Map<number, NativeWorkbench>()

function nativeView(owner: () => BrowserWindow, container: View, partition: string, options?: { detachWhenHidden?: boolean }): NativeView {
  const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
  let attached = !options?.detachWhenHidden
  if (attached) container.addChildView(view)
  view.setVisible(false)
  return {
    webContents: view.webContents,
    setBounds: bounds => view.setBounds(bounds),
    setBorderRadius: radius => view.setBorderRadius(radius),
    setVisible: visible => {
      if (options?.detachWhenHidden && visible && !attached) { container.addChildView(view); attached = true }
      view.setVisible(visible)
      if (options?.detachWhenHidden && !visible && attached) { container.removeChildView(view); attached = false }
    },
    dispose: () => {
      if (attached && !owner().isDestroyed()) container.removeChildView(view)
      attached = false
      if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
    },
    canGoBack: () => view.webContents.navigationHistory.canGoBack(),
    canGoForward: () => view.webContents.navigationHistory.canGoForward(),
    goBack: () => view.webContents.navigationHistory.goBack(),
    goForward: () => view.webContents.navigationHistory.goForward(),
  }
}

export const modernPlatform: DesktopPlatform = {
  features: { design: true, browserControl: true, chromeImport: true, officePreview: true },
  appName: 'MonkeyAI',
  appScheme: 'monkeyai',
  developmentAppScheme: 'monkeyai-dev',
  webDist: 'dist',
  updateUrlEnvironment: 'MONKEYAI_UPDATE_URL',
  userDataEnvironment: 'MONKEYAI_USER_DATA',
  WebSocket,
  // node-pty 自带的 conpty.dll 结束终端时直接关闭伪终端；系统自带的 ConPTY 要 fork 一个查询代理，
  // 而 RunAsNode 熔断关闭后 fork 出来的是一个完整的应用实例（docs/WINDOWS-UPDATE-HARDENING-PLAN.md 4.6）。
  // 现场出问题时设 MONKEYAI_CONPTY_DLL=0 退回系统 ConPTY
  ...(process.platform === 'win32' && process.env.MONKEYAI_CONPTY_DLL !== '0' ? { terminalOptions: { useConptyDll: true } } : {}),
  createWorkbench(ownerId, windowId, preferences) {
    let owner = BrowserWindow.fromId(windowId)
    if (!owner || workbenches.has(ownerId)) throw new Error('Invalid workbench owner')
    const container = new View(), page = new WebContentsView({ webPreferences: preferences })
    const children = new Set<NativeView>()
    let disposed = false
    container.addChildView(page)
    container.setVisible(false)
    owner.contentView.addChildView(container)
    const workbench: NativeWorkbench = {
      webContents: page.webContents,
      setBounds: bounds => { container.setBounds(bounds); page.setBounds({ ...bounds, x: 0, y: 0 }) },
      setVisible: visible => { container.setVisible(visible); page.setVisible(visible) },
      move: id => {
        const next = BrowserWindow.fromId(id)
        if (!next || disposed) throw new Error('View owner no longer exists')
        if (!owner!.isDestroyed()) owner!.contentView.removeChildView(container)
        owner = next
        owner.contentView.addChildView(container)
      },
      createView: (partition, options) => {
        if (disposed) throw new Error('View owner no longer exists')
        const child = nativeView(() => owner!, container, partition, options)
        const close = child.dispose
        child.dispose = () => { children.delete(child); close() }
        children.add(child)
        return child
      },
      dispose: () => {
        if (disposed) return
        disposed = true
        workbenches.delete(ownerId)
        for (const child of [...children]) child.dispose()
        if (!owner!.isDestroyed()) owner!.contentView.removeChildView(container)
        if (!page.webContents.isDestroyed()) page.webContents.close({ waitForBeforeUnload: false })
      },
    }
    workbenches.set(ownerId, workbench)
    return workbench
  },
  createView(ownerId, partition, options) {
    const workbench = workbenches.get(ownerId)
    if (workbench) return workbench.createView(partition, options)
    const owner = BrowserWindow.fromId(ownerId)
    if (!owner) throw new Error('View owner no longer exists')
    return nativeView(() => owner, owner.contentView, partition, options)
  },
  registerAppProtocol(scheme, handler) {
    protocol.handle(scheme, handler)
  },
  registerPreviewProtocol(partition, scheme, handler) {
    session.fromPartition(partition).protocol.handle(scheme, handler)
  },
  protectFrames(contentsId, allow) {
    webContents.fromId(contentsId)?.on('will-frame-navigate', allow
      ? event => { if (!allow(event.url)) event.preventDefault() }
      : preventPreviewNavigation)
  },
  fetch: (input, init) => net.fetch(input, init),
}
