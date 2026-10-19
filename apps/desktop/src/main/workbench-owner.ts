/**
 * [INPUT]: 依赖 Electron 的页面和窗口接口；原生视图由平台工作台持有。
 * [OUTPUT]: 定义 WorkspaceOwner 与 WorkbenchRegistration，关联页面、原生窗口与应用工作台身份。
 * [POS]: 将业务页面身份与操作系统窗口分开；同一窗口内的设备具有不同 owner。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents } from 'electron'

export interface WorkspaceOwner {
  readonly id: number
  readonly webContents: WebContents
  isDestroyed(): boolean
  isFocused(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  getContentSize(): number[]
  restore(): void
  show(): void
  focus(): void
  on: EventEmitter['on']
  once: EventEmitter['once']
  removeListener: EventEmitter['removeListener']
}

/** 原生对话框仍接收真实窗口；页面身份不随显示容器变化。 */
export interface WorkbenchRegistration {
  owner: WorkspaceOwner
  window(): BrowserWindow
  application?: boolean
}
