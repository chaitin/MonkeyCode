/**
 * [INPUT]: 依赖 Electron 原生窗口的全屏事件、显隐操作和宿主退出状态。
 * [OUTPUT]: hideMainWindowOnClose 注册收进托盘的行为。showAppWindow 取消待执行的隐藏并显示窗口。
 * [POS]: 窗口工厂、工作台、登录和通知共用的显隐策略，按原生窗口记录待执行的隐藏。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserWindow } from 'electron'

const hideOnFullScreenExit = new WeakSet<BrowserWindow>()

export function showAppWindow(win: BrowserWindow): void {
  hideOnFullScreenExit.delete(win)
  win.show()
}

export function hideMainWindowOnClose(win: BrowserWindow, quitting: () => boolean): void {
  let inFullScreenSpace = false
  if (process.platform === 'darwin') {
    // 手动退出时 isFullScreen() 会提前变为 false，Space 的生命周期以系统事件为准。
    win.on('enter-full-screen', () => { inFullScreenSpace = true })
    win.on('leave-full-screen', () => {
      inFullScreenSpace = false
      if (hideOnFullScreenExit.delete(win) && !win.isDestroyed() && !quitting()) win.hide()
    })
  }
  win.on('close', (event) => {
    if (quitting()) return
    event.preventDefault()
    if (hideOnFullScreenExit.has(win)) return
    const fullScreen = process.platform === 'darwin' && win.isFullScreen()
    if (fullScreen || inFullScreenSpace) {
      hideOnFullScreenExit.add(win)
      if (fullScreen) win.setFullScreen(false)
      return
    }
    win.hide()
  })
}
