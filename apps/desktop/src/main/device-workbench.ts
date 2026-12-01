/**
 * [INPUT]: 依赖 Electron 窗口、平台工作台视图，以及主进程的可信页面登记。
 * [OUTPUT]: 提供带显示原因的工作台激活事件。fitToWindow 将工作台及页面调整为原生窗口的内容区尺寸。
 * [POS]: 本机与远程页面共用的显示宿主。内容区尺寸暂不可用时保留已有布局。切换和移动保留连接与存储分区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents, WebPreferences } from 'electron'
import { desktopPlatform, type NativeWorkbench } from '../platform'
import { registerWorkbench } from './ipc'
import type { WorkspaceOwner } from './workbench-owner'

// 原生窗口使用正数；-1 已由既有离屏渲染能力使用，工作台从 -2 开始分配。
let nextOwnerId = -2

export class DeviceWorkbench extends EventEmitter implements WorkspaceOwner {
  readonly id = nextOwnerId--
  private readonly page: NativeWorkbench
  readonly webContents: WebContents
  private window: BrowserWindow
  private visible = false
  private destroyed = false
  private unregister: () => void

  constructor(window: BrowserWindow, preferences: WebPreferences, private readonly activate: (workbench: DeviceWorkbench) => void, private readonly deviceName?: string, readonly application = false) {
    super()
    this.window = window
    this.page = desktopPlatform().createWorkbench(this.id, window.id, preferences)
    this.webContents = this.page.webContents
    this.attach(window)
    this.unregister = registerWorkbench({ owner: this, window: () => this.window, application })
    this.webContents.once('destroyed', this.dispose)
    this.webContents.on('page-title-updated', this.updateTitle)
  }

  nativeWindow(): BrowserWindow { return this.window }
  isDestroyed(): boolean { return this.destroyed || this.window.isDestroyed() || this.webContents.isDestroyed() }
  isFocused(): boolean { return this.visible && this.window.isFocused() }
  isVisible(): boolean { return this.visible && this.window.isVisible() }
  isMinimized(): boolean { return this.window.isMinimized() }
  /**
   * 内容区尺寸。鸿蒙上 `getContentSize()` 在最大化/还原后是滞后的：`getBounds()` 已经是
   * 新尺寸，content 仍是切换前的（实测 1937x1228 vs 1298x866），按它布置的
   * WebContentsView、浏览器与预览视图都会停在旧尺寸、被裁掉一角。
   * 鸿蒙的窗口没有原生装饰，bounds 与 content 本应相等，所以直接用 bounds。
   * 其他平台保持原有语义（content 不含边框与标题栏）。
   */
  getContentSize(): number[] {
    if ((process.platform as string) !== 'ohos') return this.window.getContentSize()
    const { width, height } = this.window.getBounds()
    return [width, height]
  }
  restore(): void { this.window.restore() }
  show(): void { if (!this.isDestroyed()) this.activate(this) }
  focus(): void { this.window.focus(); this.webContents.focus() }

  private readonly updateTitle = () => {
    if (!this.visible || this.isDestroyed()) return
    const title = this.webContents.getTitle() || 'MonkeyAI'
    this.window.setTitle(this.deviceName ? `${this.deviceName} · ${title}` : title)
  }

  readonly fitToWindow = () => {
    if (this.window.isDestroyed()) return
    const [width, height] = this.getContentSize()
    if (width <= 0 || height <= 0) return
    this.page.setBounds({ x: 0, y: 0, width, height })
  }

  private attach(window: BrowserWindow): void {
    this.window = window
    window.on('resize', this.fitToWindow)
    window.once('closed', this.dispose)
    this.fitToWindow()
  }

  /** 页面及其预览作为一个整体换容器，主 frame、票据和恢复记录保持不变。 */
  move(window: BrowserWindow): void {
    if (this.isDestroyed() || window === this.window) return
    if (this.application) throw new Error('Application workbench cannot move')
    this.window.off('resize', this.fitToWindow)
    this.window.off('closed', this.dispose)
    this.page.move(window.id)
    this.attach(window)
  }

  setVisible(visible: boolean, reason: 'workbench' | 'settings' = 'workbench'): void {
    if (this.isDestroyed()) return
    this.visible = visible
    this.page.setVisible(visible)
    if (visible) {
      this.fitToWindow()
      this.updateTitle()
      this.webContents.send('devices:activated', reason)
    }
  }

  readonly dispose = (): void => {
    if (this.destroyed) return
    this.destroyed = true
    this.unregister?.()
    this.window.off('resize', this.fitToWindow)
    this.window.off('closed', this.dispose)
    this.emit('closed')
    this.page.dispose()
  }
}
