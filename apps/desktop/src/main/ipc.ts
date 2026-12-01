/**
 * [INPUT]: 依赖 Electron 窗口、登记的工作台及两代共有的 frame 属性。
 * [OUTPUT]: 提供可信 IPC、工作台查找、主 frame 身份快照、渲染进程崩溃与 frame 存活检查、参数校验。
 * [POS]: renderer 进入原生宿主的边界；只有窗口主页面或显式登记的工作台主 frame 可调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents, type WebFrameMain } from 'electron'
import { ErrorCode } from '@monkeyai/protocol'
import type { WorkbenchRegistration, WorkspaceOwner } from './workbench-owner'

// 主进程对 renderer 的唯一入口：只接受我们自己创建的窗口主 frame 发来的请求，
// 参数先经校验函数变成确定的类型，再交给 handler。内嵌浏览器和 HTML 预览这些子视图没有 preload，
// 本来就发不了 invoke；这里再挡一层，避免将来给别的 frame 开口子时把整套通道一起暴露。

export type Validate<A extends unknown[]> = (args: unknown[]) => A

let checkTarget: (channel: string, event: IpcMainInvokeEvent) => void = () => {}
export function setTargetAccessCheck(check: typeof checkTarget): void { checkTarget = check }

const workbenches = new Map<WebContents, WorkbenchRegistration>()
/** 只由主进程创建工作台时登记；普通网页和预览视图不能注册。 */
export function registerWorkbench(registration: WorkbenchRegistration): () => void {
  const contents = registration.owner.webContents
  if (workbenches.has(contents)) throw new Error(ErrorCode.invalidSender)
  workbenches.set(contents, registration)
  return () => { if (workbenches.get(contents) === registration) workbenches.delete(contents) }
}

/** 本机执行能力的界面归属显式登记，不从窗口顺序或当前显示的远程设备推断。 */
export function applicationWorkspace(): WorkspaceOwner | null {
  for (const registration of workbenches.values()) {
    if (registration.application && !registration.owner.isDestroyed()) return registration.owner
  }
  return null
}

export function workspaceOwner(contents: WebContents): WorkspaceOwner | null {
  const registration = workbenches.get(contents)
  if (registration) return registration.owner.isDestroyed() ? null : registration.owner
  const window = BrowserWindow.fromWebContents(contents)
  return window?.webContents === contents ? window : null
}

export function trustedWorkspace(event: IpcMainInvokeEvent | IpcMainEvent): WorkspaceOwner {
  const owner = workspaceOwner(event.sender)
  if (!owner || event.senderFrame !== owner.webContents.mainFrame) throw new Error(ErrorCode.invalidSender)
  return owner
}

/** invoke 与 send 均校验登记的主 frame；返回实际承载工作台的窗口。 */
export function trustedWindow(event: IpcMainInvokeEvent | IpcMainEvent): BrowserWindow {
  const registration = workbenches.get(event.sender)
  if (registration) {
    trustedWorkspace(event)
    const window = registration.window()
    if (window.isDestroyed()) throw new Error(ErrorCode.invalidSender)
    return window
  }
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) throw new Error(ErrorCode.invalidSender)
  return owner
}

/** 异步请求保存编号快照；Electron 22 重载时可能复用 WebFrameMain 对象。 */
export interface MainFrameIdentity {
  readonly frame: WebFrameMain
  readonly processId: number
  readonly routingId: number
}

export function captureMainFrame(contents: WebContents): MainFrameIdentity {
  try {
    if (contents.isDestroyed()) throw new Error(ErrorCode.invalidSender)
    const frame = contents.mainFrame
    const { processId, routingId } = frame
    if (typeof frame.url !== 'string' || !Number.isInteger(processId) || !Number.isInteger(routingId) || processId < 0 || routingId < 0) throw new Error(ErrorCode.invalidSender)
    return { frame, processId, routingId }
  } catch { throw new Error(ErrorCode.invalidSender) }
}

export function mainFrameAlive(contents: WebContents, expected?: MainFrameIdentity): boolean {
  if (contents.isDestroyed()) return false
  // 两代 Electron 的 url getter 都会拒绝已销毁的 frame；空 URL 仍表示 frame 存在。
  // Electron 22 重载后可能复用 frame 对象；异步来源还必须核对捕获的进程和路由编号。
  try {
    const frame = contents.mainFrame
    return (expected === undefined || frame === expected.frame && frame.processId === expected.processId && frame.routingId === expected.routingId) && typeof frame.url === 'string'
  }
  catch { return false }
}

export function rendererAlive(win: WorkspaceOwner): boolean {
  // 崩溃后仍可能读到空 URL 的主 frame；首次导航前的正常页面也可能有空 URL。
  return !win.isDestroyed() && mainFrameAlive(win.webContents) && !win.webContents.isCrashed()
}

export function liveWindows(): WorkspaceOwner[] {
  const owners = new Map<WebContents, WorkspaceOwner>()
  for (const window of BrowserWindow.getAllWindows()) owners.set(window.webContents, window)
  for (const registration of workbenches.values()) owners.set(registration.owner.webContents, registration.owner)
  return [...owners.values()].filter(rendererAlive)
}

export function handle<A extends unknown[], R>(channel: string, validate: Validate<A>, handler: (event: IpcMainInvokeEvent, ...args: A) => R): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    trustedWindow(event)
    checkTarget(channel, event)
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
