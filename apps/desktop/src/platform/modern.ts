/**
 * [INPUT]: 依赖现代 Electron 的视图、导航、协议与网络 API，以及共用的手动跳转适配。
 * [OUTPUT]: 提供 modernPlatform，Windows 声明首屏恢复能力，按工作台组合页面与预览；接入 Chromium 新页保留 opener，页面销毁后仍可安全重复回收；网络请求可指定 session，图片剪贴板使用异步 ClipboardItem 写入。
 * [POS]: 现代桌面适配器；工作台整体移动且保留主 frame；外壳与原生网页同步圆角，内容尺寸和位置不变；后台浏览器摘下以保留宿主焦点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, ClipboardItem, clipboard, View, WebContentsView, net, protocol, session, webContents } from 'electron'
import type { DesktopPlatform, NativeView, NativeViewOptions, NativeWorkbench } from './index'
import { preventPreviewNavigation } from './frame-navigation'
import { fetchNetwork } from './network'

const workbenches = new Map<number, NativeWorkbench>()

function nativeView(owner: () => BrowserWindow, container: View, partition: string, options?: NativeViewOptions): NativeView {
  const view = new WebContentsView({ ...options?.windowOptions, webPreferences: { ...options?.windowOptions?.webPreferences, partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
  // 页面自行关闭后，原生 view.webContents 可能已被清空；保留同一引用完成回收。
  const contents = view.webContents
  // Electron 只提供四角同半径。圆角层向上延伸，内容仍保持原尺寸和坐标。
  // 最外层限定命中与裁切范围，扩出的圆角层不会覆盖工具栏。
  const frame = new View(), clip = new View()
  frame.addChildView(clip)
  clip.addChildView(view)
  let area = { x: 0, y: 0, width: 0, height: 0 }, radius = 0, squareTop = false
  const layout = () => {
    const rounded = Math.min(radius, Math.floor(area.width / 2), Math.floor(area.height / 2))
    const inset = squareTop ? rounded : 0
    frame.setBounds(area)
    clip.setBounds({ x: 0, y: -inset, width: area.width, height: area.height + inset })
    clip.setBorderRadius(rounded)
    view.setBounds({ x: 0, y: inset, width: area.width, height: area.height })
    // 原生网页不继承普通 View 的裁切，必须同步设置才能保住面板底角。
    view.setBorderRadius(rounded)
  }
  let attached = !options?.detachWhenHidden, disposed = false
  if (attached) container.addChildView(frame)
  frame.setVisible(false)
  view.setVisible(false)
  return {
    webContents: contents,
    withFrameCapture: capture => capture(),
    setBounds: bounds => { area = bounds; layout() },
    setBackgroundColor: color => view.setBackgroundColor(color),
    setBorderRadius: (value, top) => { radius = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0; squareTop = top === true; layout() },
    setVisible: visible => {
      if (disposed) return
      if (options?.detachWhenHidden && visible && !attached) { container.addChildView(frame); attached = true }
      frame.setVisible(visible)
      view.setVisible(visible)
      if (options?.detachWhenHidden && !visible && attached) { container.removeChildView(frame); attached = false }
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      if (attached && !owner().isDestroyed()) container.removeChildView(frame)
      attached = false
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
    },
    canGoBack: () => contents.navigationHistory.canGoBack(),
    canGoForward: () => contents.navigationHistory.canGoForward(),
    goBack: () => contents.navigationHistory.goBack(),
    goForward: () => contents.navigationHistory.goForward(),
  }
}

export const modernPlatform: DesktopPlatform = {
  supportsWindowOpenView: true,
  windowsRendererStartupRecovery: process.platform === 'win32',
  features: { design: true, browserControl: true, chromeImport: true, officePreview: true },
  appName: 'MonkeyAI',
  appScheme: 'monkeyai',
  developmentAppScheme: 'monkeyai-dev',
  webDist: 'dist',
  updateUrlEnvironment: 'MONKEYAI_UPDATE_URL',
  updateTargetPath: process.platform === 'win32'
    ? 'win/x64'
    : process.platform === 'darwin'
      ? `mac/${process.arch === 'arm64' ? 'arm64' : 'x64'}`
      : `linux/${process.arch === 'arm64' ? 'arm64' : 'x64'}`,
  userDataEnvironment: 'MONKEYAI_USER_DATA',
  WebSocket,
  writeClipboardImage: png => clipboard.write([new ClipboardItem({ 'image/png': new Blob([Uint8Array.from(png)], { type: 'image/png' }) })]),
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
  fetch: (input, init, target) => (init?.redirect ?? (typeof input === 'string' ? undefined : input.redirect)) === 'manual'
    ? fetchNetwork(input, init, target)
    : target ? target.fetch(input, init) : net.fetch(input, init),
}
