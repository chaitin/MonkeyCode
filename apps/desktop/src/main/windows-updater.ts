/**
 * [INPUT]: 依赖 electron-updater 的 NSIS 更新器、文件解析与检查更新所得的版本索引。
 * [OUTPUT]: 提供 WindowsUpdater；restoreDownloadedUpdate 仅恢复有效缓存，不发起安装包下载。
 * [POS]: Windows 缓存恢复适配层；复用 SDK 的 sha512 校验、下载记录与就绪事件，普通下载和安装沿用 NSIS 实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { NsisUpdater, type UpdateCheckResult } from 'electron-updater'
import { findFile } from 'electron-updater/out/providers/Provider'

const CACHE_MISS = new Error('No cached Windows update')

export class WindowsUpdater extends NsisUpdater {
  async restoreDownloadedUpdate(result: UpdateCheckResult): Promise<void> {
    const updateInfoAndProvider = this.updateInfoAndProvider
    if (!result.isUpdateAvailable || !result.cancellationToken || !updateInfoAndProvider) return
    try {
      const fileInfo = findFile(updateInfoAndProvider.provider.resolveFiles(updateInfoAndProvider.info), 'exe')
      // 本项目发布完整 NSIS 安装包；分离的 web installer 还需校验配套包，不在此恢复。
      if (!fileInfo || fileInfo.packageInfo) return
      await this.executeDownload({
        fileExtension: 'exe',
        fileInfo,
        downloadUpdateOptions: { updateInfoAndProvider, requestHeaders: {}, cancellationToken: result.cancellationToken },
        // SDK 先验证缓存，命中才发布 update-downloaded；未命中直接结束，禁止回退到网络下载。
        task: () => Promise.reject(CACHE_MISS),
      })
    } catch (error) {
      if (error !== CACHE_MISS) this._logger.warn(`Cannot restore cached Windows update: ${String(error)}`)
    }
  }
}
