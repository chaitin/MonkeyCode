/**
 * [INPUT]: 依赖可信设备目标、固定页面工作台，以及窗口工厂与应用设置返回记录。
 * [OUTPUT]: 提供 DeviceWorkbenches，选择设备、另开窗口和返回应用设置前的工作台。唤起时按页面恢复崩溃进程。Windows 窗口从隐藏或最小化恢复后重新布局并请求重绘。
 * [POS]: 客户端显示协调器；同一设备复用同一页面，显示切换不改变票据或执行归属。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserWindow, WebContents } from 'electron'
import { deviceKey, type DeviceTarget } from '@monkeyai/protocol'
import type { DeviceWorkbench } from './device-workbench'
import { rendererAlive } from './ipc'
import { showAppWindow } from './window-visibility'

export interface DeviceWorkbenchFactory {
  local(): DeviceWorkbench
  window(target: DeviceTarget): BrowserWindow
  page(window: BrowserWindow, target: DeviceTarget): DeviceWorkbench
}

export class DeviceWorkbenches {
  private readonly devices = new Map<string, DeviceWorkbench>()
  private readonly active = new Map<BrowserWindow, DeviceWorkbench>()
  private readonly observed = new WeakSet<DeviceWorkbench>()
  private settingsReturn: DeviceWorkbench | null = null

  constructor(private readonly factory: DeviceWorkbenchFactory) {}

  has(target: DeviceTarget): boolean { const value = this.devices.get(deviceKey(target)); return Boolean(value && !value.isDestroyed()) }

  activate(workbench: DeviceWorkbench, reason: 'workbench' | 'settings' = 'workbench'): void {
    if (workbench.isDestroyed()) return
    const window = workbench.nativeWindow(), previous = this.active.get(window)
    this.active.set(window, workbench)
    if (!this.observed.has(workbench)) {
      this.observed.add(workbench)
      workbench.webContents.on('focus', () => {
        const current = this.active.get(workbench.nativeWindow())
        // 隐藏页面的弹窗收尾可能恢复旧输入焦点；键盘只能交给当前可见工作台。
        if (current && current !== workbench && !current.isDestroyed() && current.nativeWindow().isFocused()) current.webContents.focus()
      })
    }
    if (previous !== workbench) previous?.setVisible(false)
    const minimized = window.isMinimized()
    const restoringOnWindows = process.platform === 'win32' && (minimized || !window.isVisible())
    workbench.setVisible(true, reason)
    if (minimized) window.restore()
    showAppWindow(window)
    if (restoringOnWindows) {
      // 显示前先选好页面，显示后用实际内容区重新布局。恢复窗口不一定伴随 resize。
      workbench.fitToWindow()
      window.webContents.invalidate()
    }
    workbench.focus()
  }

  local(): void {
    this.settingsReturn = null
    this.activate(this.factory.local())
  }

  showMain(localPayloadRetryStarted = false): void {
    const local = this.factory.local()
    const active = this.active.get(local.nativeWindow())
    const current = active && !active.isDestroyed() ? active : local
    if (!localPayloadRetryStarted && !rendererAlive(local)) local.webContents.reload()
    if (current !== local && !rendererAlive(current)) current.webContents.reload()
    this.activate(current)
  }

  /** 只创建一份设备页面；弹出或收回都移动同一页面及其原生预览。 */
  open(target: DeviceTarget, newWindow: boolean): void {
    const reason = this.settingsReturn ? 'settings' : 'workbench'
    this.settingsReturn = null
    if (target.transport === 'local') { this.local(); return }
    const key = deviceKey(target), local = this.factory.local()
    let workbench = this.devices.get(key)
    if (workbench?.isDestroyed()) { this.devices.delete(key); workbench = undefined }
    const destination = newWindow
      ? workbench && workbench.nativeWindow() !== local.nativeWindow() ? workbench.nativeWindow() : this.factory.window(target)
      : local.nativeWindow()
    if (!workbench) {
      workbench = this.factory.page(destination, target)
      this.devices.set(key, workbench)
      const created = workbench
      created.once('closed', () => {
        if (this.devices.get(key) === created) this.devices.delete(key)
        if (this.settingsReturn === created) this.settingsReturn = null
        const window = created.nativeWindow()
        if (this.active.get(window) === created) {
          this.active.delete(window)
          if (window === local.nativeWindow() && !local.isDestroyed()) this.activate(local)
        }
      })
    } else if (workbench.nativeWindow() !== destination) {
      const previous = workbench.nativeWindow()
      if (this.active.get(previous) === workbench) this.active.delete(previous)
      workbench.move(destination)
      if (previous === local.nativeWindow()) this.activate(local)
      else if (!previous.isDestroyed()) previous.destroy()
    }
    this.activate(workbench, reason)
  }

  openSettings(sender: WebContents, section: string): void {
    const local = this.factory.local()
    this.settingsReturn = [...this.devices.values()].find(value => value.webContents === sender && !value.isDestroyed()) ?? null
    this.activate(local)
    local.webContents.send('settings:open', section)
  }

  closeSettings(sender: WebContents): void {
    if (sender !== this.factory.local().webContents) return
    const previous = this.settingsReturn
    this.settingsReturn = null
    if (previous && !previous.isDestroyed()) this.activate(previous, 'settings')
  }

  close(sender: WebContents): void {
    const workbench = [...this.devices.values()].find(value => value.webContents === sender)
    if (!workbench) return
    const window = workbench.nativeWindow(), local = this.factory.local()
    workbench.dispose()
    if (window !== local.nativeWindow() && !window.isDestroyed()) window.destroy()
  }

  clear(): void {
    this.settingsReturn = null
    if (!this.devices.size) return
    const local = this.factory.local()
    for (const workbench of [...this.devices.values()]) {
      const window = workbench.nativeWindow()
      workbench.dispose()
      if (window !== local.nativeWindow() && !window.isDestroyed()) window.destroy()
    }
    this.devices.clear()
    this.active.clear()
    if (!local.isDestroyed()) this.activate(local)
  }
}
