import { app, ipcMain, Notification } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '@monkeyai/host-bridge'

// 自动更新（electron-updater）。
// 更新源来自打包时写进 Resources/app-update.yml 的 publish 配置；
// 环境变量 MONKEYAI_UPDATE_URL 可覆盖，供私有化部署和本地测试。
// 平台差异：macOS 要求应用已签名，否则 updater 拒绝安装；Linux 只支持 AppImage；deb 走 apt。
// IPC 在开发版也注册，只是返回 unsupported，设置页据此显示说明而不是报错。

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

let status: UpdateStatus = { state: 'idle' }

export function setupUpdater(): void {
  if (!app.isPackaged) {
    status = { state: 'unsupported' }
    ipcMain.handle('update:status', () => status)
    ipcMain.handle('update:check', () => status)
    ipcMain.handle('update:install', () => undefined)
    console.log('[updater] skipped: not packaged')
    return
  }

  const override = process.env.MONKEYAI_UPDATE_URL
  if (override) {
    autoUpdater.setFeedURL({ provider: 'generic', url: override })
    console.log(`[updater] feed url overridden: ${override}`)
  }

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    status = { state: 'checking' }
    console.log('[updater] checking')
  })
  autoUpdater.on('update-available', (info) => {
    status = { state: 'available', version: info.version }
    console.log(`[updater] available: ${info.version}`)
  })
  autoUpdater.on('update-not-available', (info) => {
    status = { state: 'none', version: info.version }
    console.log(`[updater] up to date: ${info.version}`)
  })
  autoUpdater.on('download-progress', (p) => console.log(`[updater] downloading ${p.percent.toFixed(0)}%`))
  autoUpdater.on('update-downloaded', (info) => {
    status = { state: 'downloaded', version: info.version }
    console.log(`[updater] downloaded: ${info.version}`)
    if (Notification.isSupported()) {
      new Notification({ title: 'MonkeyAI 有新版本', body: `${info.version} 已下载，退出时自动安装` }).show()
    }
  })
  autoUpdater.on('error', (err) => {
    status = { state: 'error', message: err.message }
    console.error(`[updater] error: ${err.message}`)
  })

  // 网络失败时 checkForUpdates 会 reject；错误已由 'error' 事件记录，这里只吞掉 rejection
  const check = async (): Promise<UpdateStatus> => {
    await autoUpdater.checkForUpdates().catch(() => null)
    return status
  }

  ipcMain.handle('update:status', () => status)
  ipcMain.handle('update:check', () => check())
  ipcMain.handle('update:install', () => autoUpdater.quitAndInstall())

  void check()
  setInterval(() => void check(), CHECK_INTERVAL_MS)
}
