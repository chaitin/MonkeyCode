/**
 * [INPUT]: 依赖 Electron 22 BrowserView、旧协议适配、网络、frame 规则与 ws。
 * [OUTPUT]: 提供 Win7 DesktopPlatform；按窗口挂载或摘下 BrowserView。
 * [POS]: 共享主进程的旧版原生边界；原生圆角不可用，位置与可见性保持独立。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserView, BrowserWindow, protocol, session } from 'electron'
import WebSocket from 'ws'
import type { DesktopPlatform, NativeView } from '../../../desktop/src/platform'
import { verifyUpdateSignature, installVerifiedUpdate } from './update-signature'
import { features } from '../features'
import { fetch } from './fetch'
import { registerProtocol } from './protocol'
import { protectFrames } from './frames'

export const platform: DesktopPlatform = {
  features,
  terminalOptions: { useConpty: false, useConptyDll: false },
  updateSecurity: {
    verify: verifyUpdateSignature,
    install: (publishers, file, args, sha512, beforeLaunch) => installVerifiedUpdate(publishers, file, args, sha512, { beforeLaunch }),
  },
  appName: 'MonkeyAI Legacy',
  appScheme: 'monkeyai-legacy',
  developmentAppScheme: 'monkeyai-legacy-dev',
  webDist: 'dist-win7',
  updateUrlEnvironment: 'MONKEYAI_WIN7_UPDATE_URL',
  userDataEnvironment: 'MONKEYAI_WIN7_USER_DATA',
  WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
  createView(ownerId, partition) {
    const owner = BrowserWindow.fromId(ownerId)
    if (!owner) throw new Error('View owner no longer exists')
    const view = new BrowserView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    const contents = view.webContents as Electron.WebContents & { destroy(): void }
    let attached = false
    let bounds: Electron.Rectangle | undefined
    const setVisible = (visible: boolean) => {
      if (owner.isDestroyed() || attached === visible || visible && contents.isDestroyed()) return
      if (visible) { owner.addBrowserView(view); if (bounds) view.setBounds(bounds) }
      else owner.removeBrowserView(view)
      attached = visible
    }
    return {
      // 两代 Electron 的类型不同；业务使用的公共 WebContents 能力由原生烟测覆盖。
      webContents: contents as unknown as NativeView['webContents'],
      // 未挂载时 Cocoa 没有父视图高度；挂载后再重放边界，避免坐标落到窗口外。
      setBounds: value => { bounds = { ...value }; if (attached) view.setBounds(bounds) },
      setBorderRadius: () => {},
      setVisible,
      // Electron 22 的 BrowserView 观察者不销毁 close() 的页面；使用固定版本已绑定的 destroy。
      dispose: () => { setVisible(false); if (!contents.isDestroyed()) contents.destroy() },
      canGoBack: () => contents.canGoBack(),
      canGoForward: () => contents.canGoForward(),
      goBack: () => contents.goBack(),
      goForward: () => contents.goForward(),
    }
  },
  registerAppProtocol: (scheme, handler) => registerProtocol(protocol, scheme, handler),
  registerPreviewProtocol: (partition, scheme, handler) => registerProtocol(session.fromPartition(partition).protocol, scheme, handler),
  protectFrames,
  fetch,
}
