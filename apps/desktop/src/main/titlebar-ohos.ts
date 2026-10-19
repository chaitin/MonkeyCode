/**
 * [INPUT]: 依赖 Electron 的 screen / BrowserWindow 与 IPC。
 * [OUTPUT]: 提供 setupOhosTitlebar，在鸿蒙上为自绘标题栏提供拖动与窗口三键。
 * [POS]: 桌面主进程的窗口外观适配层（仅 OpenHarmony）；渲染层通过 preload 暴露的
 *        window.ohosTitlebar 调用。其他平台不注册任何通道。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, BrowserWindow, ipcMain, screen, type IpcMainEvent } from 'electron'
import { trustedWindow } from './ipc'

// OpenHarmony 上 titleBarStyle: 'hidden' 会连带关掉原生标题栏拖动
// （web_engine 的 AppWindowAdapter.setUseNativeFrame 里 setWindowTitleMoveEnabled(false)），
// 且 -webkit-app-region: drag 依赖的 NonClientHitTest 在 OHOS 版本里没有实现。
// 所以拖动改由渲染层发起、主进程跟随光标实现：
//   按下时记住「光标 - 窗口左上角」的偏移，之后按帧用真实光标位置反推窗口位置。
// 用光标而不是 mousemove 的位移，渲染进程卡顿也不会让窗口落后于指针。

/**
 * 跟随光标的间隔。setPosition 在鸿蒙上转成 moveWindowToAsync + resizeAsync（见
 * AppWindowAdapter.setBounds），都是异步且会排队，所以按 30fps 采样并对相同坐标去重，
 * 避免积压后窗口追不上指针。
 */
const DRAG_INTERVAL_MS = 33

interface DragSession {
  window: BrowserWindow
  offsetX: number
  offsetY: number
  lastX: number
  lastY: number
  timer: NodeJS.Timeout
}

const sessions = new Map<number, DragSession>()

/**
 * 自己记住窗口是否最大化。
 * 鸿蒙上 Electron 的 isMaximized() 在窗口被 ArkTS 窗口 maximize 后不一定跟着变，
 * 只看它会让「还原」按钮又发一次 maximize，表现就是点了没反应、内容尺寸不变。
 * 这里以点击切换为准，并用 maximize/unmaximize 事件校正。
 */
const maximized = new WeakMap<BrowserWindow, boolean>()

function stopDrag(webContentsId: number): void {
  const session = sessions.get(webContentsId)
  if (!session) return
  clearInterval(session.timer)
  sessions.delete(webContentsId)
}

function stopAllDrags(): void {
  for (const id of [...sessions.keys()]) stopDrag(id)
}

/** 仅 OpenHarmony 需要；其他平台直接返回，不注册任何通道 */
export function setupOhosTitlebar(): void {
  // Electron 的 Platform 类型不含 'ohos'（鸿蒙运行时确实返回 'ohos'），用 string 比较绕过收窄
  if ((process.platform as string) !== 'ohos') return

  // 拖动用 send 而不是 invoke：按下/抬起是高频且不需要回执的事件。
  ipcMain.on('ohos:titlebar:drag-start', (event: IpcMainEvent) => {
    let win: BrowserWindow
    try {
      win = trustedWindow(event)
    } catch {
      return
    }
    if (win.isMaximized() || win.isFullScreen()) return

    stopDrag(event.sender.id)
    const cursor = screen.getCursorScreenPoint()
    const [x, y] = win.getPosition()
    const session: DragSession = {
      window: win,
      offsetX: cursor.x - x,
      offsetY: cursor.y - y,
      lastX: x,
      lastY: y,
      timer: setInterval(() => {
        if (win.isDestroyed()) {
          stopDrag(event.sender.id)
          return
        }
        const point = screen.getCursorScreenPoint()
        const nextX = Math.round(point.x - session.offsetX)
        const nextY = Math.round(point.y - session.offsetY)
        // 光标没动就不发，减少底层的异步调用
        if (nextX === session.lastX && nextY === session.lastY) return
        session.lastX = nextX
        session.lastY = nextY
        win.setPosition(nextX, nextY)
      }, DRAG_INTERVAL_MS),
    }
    sessions.set(event.sender.id, session)
    // 渲染进程消失（崩溃或被关闭）时定时器必须停，否则会一直持有已销毁的窗口
    win.webContents.once('destroyed', () => stopDrag(event.sender.id))
  })

  ipcMain.on('ohos:titlebar:drag-end', (event: IpcMainEvent) => {
    stopDrag(event.sender.id)
  })

  // 三键复用标准 BrowserWindow API；close() 会走项目的「收进托盘」逻辑。
  ipcMain.on('ohos:titlebar:minimize', (event: IpcMainEvent) => {
    try {
      trustedWindow(event).minimize()
    } catch {}
  })

  ipcMain.on('ohos:titlebar:toggle-maximize', (event: IpcMainEvent) => {
    try {
      const win = trustedWindow(event)
      const was = maximized.get(win) ?? win.isMaximized()
      if (was) {
        win.unmaximize()
        maximized.set(win, false)
      } else {
        win.maximize()
        maximized.set(win, true)
      }
    } catch {}
  })

  ipcMain.on('ohos:titlebar:close', (event: IpcMainEvent) => {
    try {
      trustedWindow(event).close()
    } catch {}
  })

  ipcMain.handle('ohos:titlebar:state', (event) => {
    const win = trustedWindow(event)
    return { maximized: maximized.get(win) ?? win.isMaximized() }
  })

  // 最大化状态要推给渲染层，按钮图标才能跟着换。
  const track = (win: BrowserWindow): void => {
    maximized.set(win, win.isMaximized())
    const push = (state: boolean) => {
      maximized.set(win, state)
      if (win.isDestroyed() || win.webContents.isDestroyed()) return
      win.webContents.send('ohos:titlebar:maximized', state)
    }
    win.on('maximize', () => push(true))
    win.on('unmaximize', () => push(false))
  }
  // 每个窗口都要跟踪：主工作台和内置浏览器都是自绘标题栏
  for (const win of BrowserWindow.getAllWindows()) track(win)
  app.on('browser-window-created', (_event, win) => track(win))

  ipcMain.handle('ohos:titlebar:window-button-space', () => {
    // 鸿蒙没有 titlebarOverlay，返回 0；渲染层据此把三键放在最右侧
    return 0
  })

  ipcMain.on('app:before-quit-cleanup', stopAllDrags)
}
