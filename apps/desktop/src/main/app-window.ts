/**
 * [INPUT]: 依赖 Electron 窗口与屏幕、平台标题栏策略、偏好和退出状态。
 * [OUTPUT]: 提供 createAppWindow，统一主窗口、设备窗口及知识库窗口的原生外观、位置和关闭行为。
 * [POS]: 桌面原生窗口工厂；附属窗口独立关闭，只有主窗口收进托盘，页面由调用方装配。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { join } from 'node:path'
import { BrowserWindow, nativeTheme, screen } from 'electron'
import { DESKTOP_TITLEBAR_HEIGHT } from '@monkeyai/host-bridge'
import { desktopPlatform } from '../platform'
import { resourcesDir } from './paths'
import { onPrefsChanged, readPrefs } from './prefs'
import { titleBarOverlayColors } from './titlebar-colors'
import { sessionEnding } from './updater'
import { writeLog } from './logging'

const AUXILIARY_WINDOW_OFFSET = 32
const THEMED_TITLE_BAR = process.platform !== 'darwin'

export function createAppWindow(options: { title: string; auxiliary?: boolean; reference?: BrowserWindow | null; quitting(): boolean }): BrowserWindow {
  const platform = desktopPlatform()
  const titleBarColors = () => titleBarOverlayColors(readPrefs().theme, nativeTheme.shouldUseDarkColors, platform.titleBarOverlayBackground)
  const reference = options.reference ?? null
  const referenceBounds = reference && !reference.isDestroyed() ? reference.getBounds() : null
  // Electron 在 macOS 上的默认居中按整屏 frame 算，不扣菜单栏，配上 titleBarStyle: 'hidden' 还会再上移，
  // 位置按工作区算，x/y 成对给；附属窗口跟随当前屏幕，并为错开预留空间。
  const { x: areaX, y: areaY, width: areaWidth, height: areaHeight } = (referenceBounds ? screen.getDisplayMatching(referenceBounds) : screen.getPrimaryDisplay()).workArea
  const minWidth = Math.min(960, areaWidth), minHeight = Math.min(600, areaHeight)
  const offset = referenceBounds ? AUXILIARY_WINDOW_OFFSET : 0
  const width = Math.min(1440, Math.max(minWidth, areaWidth - offset))
  const height = Math.min(900, Math.max(minHeight, areaHeight - offset))
  const position = (previous: number | undefined, start: number, available: number, size: number) => {
    if (previous === undefined) return Math.round(start + (available - size) / 2)
    const end = start + available - size
    // 两侧都不足 32 像素时仍利用剩余空间；距离相同时优先右下方。
    const forward = Math.min(previous + offset, end), backward = Math.max(previous - offset, start)
    const shifted = forward - previous >= previous - backward ? forward : backward
    return Math.round(Math.max(start, Math.min(shifted, end)))
  }
  const win = new BrowserWindow({
    x: position(referenceBounds?.x, areaX, areaWidth, width),
    y: position(referenceBounds?.y, areaY, areaHeight, height),
    width,
    height,
    minWidth,
    minHeight,
    show: false,
    // 页面载入后由 index.html 的 <title> 和 web 的品牌 hook 接管；界面文件读不出来时窗口只剩这个标题，所以也按语言给
    title: options.title,
    ...(process.platform === 'linux' ? { icon: join(resourcesDir, 'icon.png') } : {}),
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...(THEMED_TITLE_BAR ? titleBarColors() : {}), height: DESKTOP_TITLEBAR_HEIGHT },
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  // Windows 关机或注销：系统会在退出途中结束进程，这时启动的安装器装不完。收进托盘的窗口同样收到这个事件。
  // 只是重启管理器要求关闭应用（close-app）时会话并不结束，不管；Electron 22 不给原因，由更新器过一阵自己恢复
  win.on('session-end', event => {
    const reasons = (event as { reasons?: unknown } | undefined)?.reasons
    if (Array.isArray(reasons) && reasons.length > 0 && reasons.every(reason => reason === 'close-app')) return
    writeLog('info', 'main', `windows session is ending (${Array.isArray(reasons) ? reasons.join(',') : 'no reason given'}); updates will not be installed on this quit`)
    sessionEnding()
  })
  if (THEMED_TITLE_BAR) {
    // 冰川蓝/浅色、磨砂灰/深色共用同一套系统明暗，nativeTheme 不一定会再发 updated，偏好里的主题也要单独跟上。
    const applyTitleBarColors = () => { if (!win.isDestroyed()) win.setTitleBarOverlay(titleBarColors()) }
    nativeTheme.on('updated', applyTitleBarColors)
    const unsubscribePrefs = onPrefsChanged((_next, patch) => { if (Object.hasOwn(patch, 'theme')) applyTitleBarColors() })
    win.on('closed', () => { nativeTheme.off('updated', applyTitleBarColors); unsubscribePrefs() })
  }
  // Windows / Linux 的菜单画在窗口顶部，视觉上不要；只隐藏不删除，菜单里的快捷键才不会跟着没。
  // DevTools 和重新加载全部由默认菜单的 accelerator 提供（Ctrl+Shift+I、Ctrl+R），不再手动补 F12 / F5。
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false)
  // 主窗口关窗收进托盘，附属窗口正常关闭；应用退出走托盘菜单或 Cmd+Q。
  win.on('close', (event) => {
    if (options.quitting() || options.auxiliary) return
    event.preventDefault()
    win.hide()
  })
  return win
}
