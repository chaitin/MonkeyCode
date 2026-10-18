/**
 * [INPUT]: 依赖 Electron 22 BrowserView、旧协议适配、网络、frame 规则与 ws。
 * [OUTPUT]: 提供 Win7 DesktopPlatform；按工作台分组挂载、隐藏与移动 BrowserView。
 * [POS]: 共享主进程的旧版原生边界；原生圆角不可用，位置与可见性保持独立。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserView, BrowserWindow, protocol, session } from 'electron'
import WebSocket from 'ws'
import type { DesktopPlatform, NativeView, NativeWorkbench } from '../../../desktop/src/platform'
import { verifyUpdateSignature, installVerifiedUpdate } from './update-signature'
import { features } from '../features'
import { fetch } from './fetch'
import { registerProtocol } from './protocol'
import { protectFrames } from './frames'

const workbenches = new Map<number, NativeWorkbench>()

function nativeView(owner: () => BrowserWindow, webPreferences: Electron.WebPreferences): NativeView {
  const view = new BrowserView({ webPreferences })
  const contents = view.webContents as Electron.WebContents & { destroy(): void }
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
    setBounds: value => { bounds = { ...value }; if (attached) view.setBounds(bounds) },
    setBorderRadius: () => {},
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
  terminalOptions: { useConpty: false, useConptyDll: false },
  updateSecurity: {
    verify: verifyUpdateSignature,
    install: (publishers, file, args, sha512, beforeLaunch, env) => installVerifiedUpdate(publishers, file, args, sha512, { beforeLaunch, env }),
  },
  appName: 'MonkeyAI Legacy',
  appScheme: 'monkeyai-legacy',
  developmentAppScheme: 'monkeyai-legacy-dev',
  webDist: 'dist-win7',
  updateUrlEnvironment: 'MONKEYAI_WIN7_UPDATE_URL',
  userDataEnvironment: 'MONKEYAI_WIN7_USER_DATA',
  WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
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
