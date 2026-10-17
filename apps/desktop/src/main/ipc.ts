/**
 * [INPUT]: 依赖 Electron 窗口、主 frame 属性与协议错误码。
 * [OUTPUT]: 提供可信 IPC 注册、参数校验与存活窗口筛选。
 * [POS]: 共享主进程的 IPC 边界；子视图不能调用宿主通道，失效 frame 不接收广播。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { ErrorCode } from '@monkeyai/protocol'

// 主进程对 renderer 的唯一入口：只接受我们自己创建的窗口主 frame 发来的请求，
// 参数先经校验函数变成确定的类型，再交给 handler。内嵌浏览器和 HTML 预览这些子视图没有 preload，
// 本来就发不了 invoke；这里再挡一层，避免将来给别的 frame 开口子时把整套通道一起暴露。

export type Validate<A extends unknown[]> = (args: unknown[]) => A

/** 请求必须来自我们的窗口主 frame；返回该窗口。invoke 与 send 两种事件都适用。 */
export function trustedWindow(event: IpcMainInvokeEvent | IpcMainEvent): BrowserWindow {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) throw new Error(ErrorCode.invalidSender)
  return owner
}

/**
 * 渲染进程还活着的窗口才能收 send。渲染进程崩溃或被杀后 BrowserWindow 和 WebContents 都不算销毁，只有主 frame 没了：
 * 往那里 send 不抛错，只会在日志里留一条 Electron 的 "Render frame was disposed"，页面什么也收不到。
 */
export function rendererAlive(win: BrowserWindow): boolean {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return false
  // 两代 Electron 的 url getter 都会拒绝已销毁的 frame；空 URL 仍表示 frame 存在。
  try { return typeof win.webContents.mainFrame.url === 'string' }
  catch { return false }
}

export function liveWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(rendererAlive)
}

export function handle<A extends unknown[], R>(channel: string, validate: Validate<A>, handler: (event: IpcMainInvokeEvent, ...args: A) => R): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    trustedWindow(event)
    return handler(event, ...validate(args))
  })
}

// 常用参数校验：不合法时抛出调用方给定的错误文本，各通道沿用自己原有的错误码

export const none: Validate<[]> = () => []

export function text(value: unknown, error: string, max = 4096): string {
  if (typeof value !== 'string' || !value || value.length > max) throw new Error(error)
  return value
}

export function flag(value: unknown, error: string): boolean {
  if (typeof value !== 'boolean') throw new Error(error)
  return value
}

export function integer(value: unknown, error: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(error)
  return value
}

export function record(value: unknown, error: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(error)
  return value as Record<string, unknown>
}
