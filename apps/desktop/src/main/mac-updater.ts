/**
 * [INPUT]: 依赖 electron-updater 的 MacUpdater 与 Electron 原生更新器的就绪和错误事件。
 * [OUTPUT]: 提供 MacUpdater；主动安装只接受本轮原生就绪事件，失败撤销监听后允许重试。
 * [POS]: macOS 主动安装适配层；宿主禁用退出自动安装，下载仅保存 ZIP，复检通过后才交给原生更新器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { autoUpdater as nativeUpdater } from 'electron'
import { MacUpdater as SdkMacUpdater } from 'electron-updater'
import { ErrorCode } from '@monkeyai/protocol'

export class MacUpdater extends SdkMacUpdater {
  private installing = false

  override quitAndInstall(): void {
    if (this.installing) return
    this.installing = true
    const clear = () => {
      this.installing = false
      nativeUpdater.removeListener('update-downloaded', onReady)
      nativeUpdater.removeListener('error', clear)
      nativeUpdater.removeListener('update-not-available', onUnavailable)
    }
    const onReady = () => {
      clear()
      try {
        if (this.autoRunAppAfterInstall) nativeUpdater.quitAndInstall()
        else this.app.quit()
      } catch (error) {
        this.dispatchError(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const onUnavailable = () => { clear(); this.dispatchError(new Error(ErrorCode.updateNotReady)) }
    // SDK 的原生就绪标志不会随换包重置，失败后的安装监听也不会撤销；每次明确安装独立交接。
    nativeUpdater.once('update-downloaded', onReady)
    nativeUpdater.once('error', clear)
    nativeUpdater.once('update-not-available', onUnavailable)
    try { nativeUpdater.checkForUpdates() }
    catch (error) { clear(); throw error }
  }
}
