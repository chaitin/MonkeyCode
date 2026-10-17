/**
 * [INPUT]: 依赖现代 Electron 的视图、导航、协议与网络 API。
 * [OUTPUT]: 提供 modernPlatform，实现 DesktopPlatform。
 * [POS]: 现代桌面适配器；按视图策略挂载与释放，后台浏览器摘下以保留宿主焦点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, WebContentsView, net, protocol, session, webContents } from 'electron'
import type { DesktopPlatform } from './index'
import { preventPreviewNavigation } from './frame-navigation'

export const modernPlatform: DesktopPlatform = {
  features: { design: true, browserControl: true, chromeImport: true, officePreview: true },
  appName: 'MonkeyAI',
  appScheme: 'monkeyai',
  developmentAppScheme: 'monkeyai-dev',
  webDist: 'dist',
  updateUrlEnvironment: 'MONKEYAI_UPDATE_URL',
  userDataEnvironment: 'MONKEYAI_USER_DATA',
  WebSocket,
  createView(ownerId, partition, options) {
    const owner = BrowserWindow.fromId(ownerId)
    if (!owner) throw new Error('View owner no longer exists')
    const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    let attached = !options?.detachWhenHidden
    if (attached) owner.contentView.addChildView(view)
    view.setVisible(false)
    return {
      webContents: view.webContents,
      setBounds: bounds => view.setBounds(bounds),
      setBorderRadius: radius => view.setBorderRadius(radius),
      setVisible: visible => {
        if (options?.detachWhenHidden && visible && !attached) {
          owner.contentView.addChildView(view)
          attached = true
        }
        view.setVisible(visible)
        if (options?.detachWhenHidden && !visible && attached) {
          owner.contentView.removeChildView(view)
          attached = false
        }
      },
      dispose: () => {
        if (attached && !owner.isDestroyed()) owner.contentView.removeChildView(view)
        if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
      },
      canGoBack: () => view.webContents.navigationHistory.canGoBack(),
      canGoForward: () => view.webContents.navigationHistory.canGoForward(),
      goBack: () => view.webContents.navigationHistory.goBack(),
      goForward: () => view.webContents.navigationHistory.goForward(),
    }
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
