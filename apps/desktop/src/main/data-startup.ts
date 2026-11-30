/**
 * [INPUT]: 读取宿主数据目录、位置记录、原数据的语言偏好与系统首选语言。
 * [OUTPUT]: 在 Electron 就绪前选定数据目录并启动日志。启动和恢复失败时按设备语言说明下一步。
 * [POS]: 正常工作台与位置恢复窗口共用的启动边界；临时窗口使用原数据的语言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import { resolveDeviceLocale, type Locale } from './locale'
import { describeDataError, locationPaths, readMarker, resolveStartup, type Startup } from './data-location'
import { setupLogging } from './logging'
import { migrationCopy } from './migration-copy'

export function dataStartupLocale(dir?: string): Locale {
  let preferred: unknown
  if (dir) {
    try { preferred = (JSON.parse(readFileSync(join(dir, 'prefs.json'), 'utf8')) as { locale?: unknown } | null)?.locale } catch { /* 源目录或偏好可能不可读 */ }
  }
  return resolveDeviceLocale(preferred, app)
}

export function preferenceDirectory(startup: Startup, defaultDir: string): string {
  if (startup.kind === 'migrate') return startup.pending.from
  if (startup.kind !== 'recover') return startup.userData
  // 插在同一路径上的另一个数据盘可能有自己的语言偏好；只从原数据或本机默认目录取值。
  const { dataDir, reason, record } = startup
  if (reason === 'deleting' && dataDir && record?.dataId && readMarker(dataDir)?.dataId === record.dataId) return dataDir
  return defaultDir
}

export function showDataStartupError(locale: Locale, kind: 'startupFailed' | 'switchFailed' | 'recoveryFailed' | 'restartFailed', error: unknown): void {
  const text = migrationCopy[locale]
  const diagnostic = describeDataError(error)
  const cause = error as NodeJS.ErrnoException | null
  const fileBlocksFolder = cause?.syscall === 'mkdir' && (cause.code === 'EEXIST' || cause.code === 'ENOTDIR')
  const advice = fileBlocksFolder ? text.fileBlocksFolder : text.checkStorage
  const next = kind === 'restartFailed' ? text.openAgain : advice + '\n' + text.openAgain
  const detail = locale === 'ar' ? '\u2068' + diagnostic + '\u2069' : diagnostic
  dialog.showErrorBox(text[kind], diagnostic ? next + '\n\n' + detail : next)
}

/** 鸿蒙桌面可从 userData 的上一级定位应用沙箱；其余宿主使用 Electron 的 appData。 */
function appDataDirectory(): string {
  try { return app.getPath('appData') } catch { return join(app.getPath('userData'), '..') }
}

export function prepareDataStartup(override: string | undefined) {
  let prefsDir = override
  try {
    const appData = appDataDirectory()
    const name = app.getName()
    const defaultDir = app.isPackaged ? app.getPath('userData') : join(appData, name)
    prefsDir ||= defaultDir
    const location = locationPaths({ platform: process.platform, localAppData: process.env.LOCALAPPDATA, appData, name })
    const startup = resolveStartup({ env: override, defaultDir, ...location })
    prefsDir = preferenceDirectory(startup, defaultDir)
    if (startup.userData !== app.getPath('userData')) app.setPath('userData', startup.userData)
    setupLogging()
    return { startup, dataPaths: { defaultDir, locationFile: location.file, recoveryDir: location.recoveryDir } }
  } catch (error) {
    showDataStartupError(dataStartupLocale(prefsDir), 'startupFailed', error)
    return process.exit(1)
  }
}
