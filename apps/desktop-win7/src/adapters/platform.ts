/**
 * [INPUT]: 依赖 Electron 22 BrowserView、旧协议适配、网络、frame 规则与 ws。runtime 连接采用 256 MiB ACP 帧预算。
 * [OUTPUT]: 提供 Win7 DesktopPlatform；标题栏使用主题实色，工作台按组挂载，截图期间维持原生捕获计数，图片剪贴板使用旧版同步接口。
 * [POS]: 共享主进程的旧版原生边界；按钮不依赖透明合成，原生圆角不可用，位置与可见性独立。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserView, BrowserWindow, clipboard, nativeImage, protocol, session } from 'electron'
import WebSocket from 'ws'
import type { DesktopPlatform, NativeView, NativeWorkbench } from '../../../desktop/src/platform'
import { features } from '../features'
import { fetch } from './fetch'
import { registerProtocol } from './protocol'
import { protectFrames } from './frames'

// 与本机 runtime 的 ACP 帧上限一致，容纳原件的 Base64 回执。
class RuntimeWebSocket extends WebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols, { maxPayload: 256 * 1024 * 1024 })
  }
}

const workbenches = new Map<number, NativeWorkbench>()

function nativeView(owner: () => BrowserWindow, webPreferences: Electron.WebPreferences): NativeView {
  const view = new BrowserView({ webPreferences })
  // Electron 22 提供捕获计数 API，但公开类型未声明；版本差异只留在此适配器。
  const contents = view.webContents as Electron.WebContents & {
    destroy(): void
    incrementCapturerCount(): void
    decrementCapturerCount(): void
  }
  let attached: BrowserWindow | null = null
  let bounds: Electron.Rectangle | undefined
  const setVisible = (visible: boolean) => {
    if (!visible) {
      if (attached && !attached.isDestroyed()) attached.removeBrowserView(view)
      attached = null
      return
    }
    const window = owner()
    if (attached || window.isDestroyed() || contents.isDestroyed()) return
    window.addBrowserView(view)
    attached = window
    if (bounds) view.setBounds(bounds)
  }
  return {
    webContents: contents as unknown as NativeView['webContents'],
    async withFrameCapture(capture) {
      // 保持可见窗口内页面的捕获状态；捕获计数不能恢复 Windows 隐藏窗口已停止的合成器。
      contents.incrementCapturerCount()
      try { return await capture() }
      finally { if (!contents.isDestroyed()) contents.decrementCapturerCount() }
    },
    setBounds: value => { bounds = { ...value }; if (attached) view.setBounds(bounds) },
    setBorderRadius: () => {},
    setBackgroundColor: color => view.setBackgroundColor(color),
    setVisible,
    dispose: () => { setVisible(false); if (!contents.isDestroyed()) contents.destroy() },
    canGoBack: () => contents.canGoBack(),
    canGoForward: () => contents.canGoForward(),
    goBack: () => contents.goBack(),
    goForward: () => contents.goForward(),
  }
}

export const platform: DesktopPlatform = {
  features,
  titleBarOverlayBackground: 'opaque',
  appName: 'MonkeyAI Legacy',
  appScheme: 'monkeyai-legacy',
  developmentAppScheme: 'monkeyai-legacy-dev',
  webDist: 'dist-win7',
  updateUrlEnvironment: 'MONKEYAI_WIN7_UPDATE_URL',
  userDataEnvironment: 'MONKEYAI_WIN7_USER_DATA',
  WebSocket: RuntimeWebSocket as unknown as typeof globalThis.WebSocket,
  async writeClipboardImage(png) { clipboard.writeImage(nativeImage.createFromBuffer(png)) },
  createWorkbench(ownerId, windowId, preferences) {
    let owner = BrowserWindow.fromId(windowId)
    if (!owner || workbenches.has(ownerId)) throw new Error('Invalid workbench owner')
    const views = new Set<{ native: NativeView; visible: boolean }>()
    let visible = false, disposed = false
    const add = (preferences: Electron.WebPreferences): NativeView => {
      if (disposed) throw new Error('View owner no longer exists')
      const view = nativeView(() => owner!, preferences), entry = { native: view, visible: false }
      views.add(entry)
      return { ...view,
        setVisible: value => { entry.visible = value; view.setVisible(visible && value) },
        dispose: () => { views.delete(entry); view.dispose() },
      }
    }
    // 两代 Electron 的 Session 类型不同，公共 webPreferences 在原生烟测中验证。
    const page = add(preferences as unknown as Electron.WebPreferences)
    page.setVisible(true)
    const workbench: NativeWorkbench = {
      webContents: page.webContents,
      setBounds: bounds => page.setBounds(bounds),
      setVisible: value => { visible = value; for (const entry of views) entry.native.setVisible(visible && entry.visible) },
      move: id => {
        const next = BrowserWindow.fromId(id)
        if (!next || disposed) throw new Error('View owner no longer exists')
        for (const entry of views) entry.native.setVisible(false)
        owner = next
        for (const entry of views) entry.native.setVisible(visible && entry.visible)
      },
      createView: partition => add({ partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }),
      dispose: () => {
        if (disposed) return
        disposed = true
        workbenches.delete(ownerId)
        for (const entry of [...views]) entry.native.dispose()
        views.clear()
      },
    }
    workbenches.set(ownerId, workbench)
    return workbench
  },
  createView(ownerId, partition) {
    const workbench = workbenches.get(ownerId)
    if (workbench) return workbench.createView(partition)
    const owner = BrowserWindow.fromId(ownerId)
    if (!owner) throw new Error('View owner no longer exists')
    return nativeView(() => owner, { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true })
  },
  registerAppProtocol: (scheme, handler) => registerProtocol(protocol, scheme, handler),
  registerPreviewProtocol: (partition, scheme, handler) => registerProtocol(session.fromPartition(partition).protocol, scheme, handler),
  protectFrames,
  fetch,
}
