/**
 * [INPUT]: 依赖 Electron、设备语言、原生更新词表、窗口显隐策略、更新控制器、平台更新适配与安装前置条件。
 * [OUTPUT]: 导出 setupUpdater 与 UpdaterHandle，供主进程启动更新并接入原生入口；skipInstallOnQuit 供迁移数据位置的重启跳过退出安装；
 * sessionEnding 供 Windows 会话结束时撤掉排队的主动安装，过一阵进程还在就允许重新请求安装。
 * [POS]: 桌面更新的宿主装配层；校验内置/服务器更新源，通用源逐段下载差分块，连接检查与通知。两版 Windows 都走 electron-updater 的标准下载与安装；
 * 兼容版在 Win7 上不核对安装包签名（electron-updater 自己会跳过），只靠 HTTPS 与更新源里的 sha512。
 * Windows 与 macOS 仅在明确请求后安装；Windows 于 will-quit 启动安装器，macOS 此时才交给原生更新器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, Notification } from 'electron'
import { autoUpdater as defaultUpdater } from 'electron-updater'
import { load } from 'js-yaml'
import type { UpdateStatus } from '@monkeyai/host-bridge'
import { createUpdateController, readUpdatePreferences } from './update-controller'
import { productName, resolveLocale } from './locale'
import { updateCopy } from './update-copy'
import { WindowsUpdater } from './windows-updater'
import { MacUpdater } from './mac-updater'
import { showAppWindow } from './window-visibility'
import { flag, handle, liveWindows, none, text } from './ipc'
import { readPrefs, writePrefsPatch } from './prefs'
import { ErrorCode } from '@monkeyai/protocol'

const windowsUpdater = process.platform === 'win32' ? new WindowsUpdater() : undefined
const autoUpdater = windowsUpdater ?? (process.platform === 'darwin' ? new MacUpdater() : defaultUpdater)
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
/** 会话真的结束时，进程在这之内就被系统结束了；过了还在运行，说明会话没有结束 */
export const SESSION_END_GRACE_MS = 60 * 1000
const version = (args: unknown[]): [string] => [text(args[0], ErrorCode.invalidUpdateVersion, 64)]
const autoDownload = (args: unknown[]): [boolean] => [flag(args[0], ErrorCode.invalidUpdatePreference)]

/** 不经渲染进程的更新入口：托盘菜单和前端产物损坏时的兜底对话框都用它 */
export interface UpdaterHandle {
  /** 更新通道是否真的可用。false 时下面三个方法都是空实现，界面不能给出点了没反应的入口。
   *  注意不能用 status.state 判断：更新源配置有误时它是 'error'，而真实控制器检查失败时也是 'error'，后者重试有意义。 */
  active: boolean
  getStatus(): UpdateStatus
  /** 检查并把结果推到界面：调用方没有界面可展示结果，弹窗由状态里的提醒自己打开 */
  check(): void
  download(): void
  install(): void
  /** 当前登录服务器下发的 desktop feed；null 恢复构建内置源。 */
  setServerFeed(feed: string | null): void
  /** 更新源配置非法：清掉旧候选并显示错误。 */
  reportSourceError(message: string): void
}

/** 由 setupUpdater 提供：会话结束时撤掉这次退出的安装，过一阵恢复 */
let suspendForSessionEnd: (() => void) | undefined

/**
 * 为迁移数据位置而重启时，不顺带安装已下载的更新：退出时启动的安装器会结束重启后的迁移窗口。
 * 更新包留在缓存里，下次启动由更新控制器恢复所属平台的安装策略。迁移排定后宿主经 canInstall 拒绝新的安装，
 * 正在安装时也不能排定迁移（data-storage.ts），所以这里不会碰上进行中的安装。
 */
export function skipInstallOnQuit(): void {
  autoUpdater.autoInstallOnAppQuit = false
}

/**
 * Windows 会话要结束（关机、注销）：系统会在退出途中结束进程，这时启动的安装器装不完、留下一半的文件。
 * 撤掉排队的主动安装，并在宽限期内拒绝新的安装请求。
 * 过了 SESSION_END_GRACE_MS 还在运行，就允许重新请求安装（Electron 22 分不清重启管理器只是要求关闭应用）。
 */
export function sessionEnding(): void {
  suspendForSessionEnd?.()
}

export interface UpdaterOptions {
  resolveOfflineFeed?: () => Promise<string | null>
  override?: string
  /** 现在不能安装时返回错误码（例如数据位置迁移已排定），安装请求以它拒绝，已下载的状态不变 */
  canInstall?: () => ErrorCode | undefined
  /** 测试用：会话结束后多久恢复安装 */
  sessionEndGraceMs?: number
}

declare const __MONKEYAI_CLIENT_FEED__: string | null

/** 更新包只有 sha512 校验，传输层必须是 HTTPS；只有本机回环地址允许 http，供打包后联调。 */
function feedUrl(value: string): string {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) {
    throw new Error('更新地址须为 HTTPS URL，且不能包含用户名、密码、查询参数或片段；本机测试可用 http://127.0.0.1。')
  }
  return url.href
}

export function setupUpdater(onStatus: (status: UpdateStatus) => void = () => {}, options: UpdaterOptions = { override: process.env.MONKEYAI_UPDATE_URL }): UpdaterHandle {
  const preferences = readUpdatePreferences(readPrefs().updates)
  const broadcast = (status: UpdateStatus) => {
    for (const win of liveWindows()) {
      try { win.webContents.send('update:state', status) } catch {}
    }
    onStatus(status)
  }
  const inactive = (state: 'unsupported' | 'unconfigured' | 'error', message?: string): UpdaterHandle => {
    let status: UpdateStatus = { state, message, revision: 0, autoDownload: preferences.autoDownload }
    handle('update:status', none, () => status)
    handle('update:check', none, () => status)
    handle('update:history', none, () => [])
    handle('update:install', none, () => { throw new Error(ErrorCode.updateNotReady) })
    for (const action of ['download', 'skip', 'remind']) handle(`update:${action}`, version, (_event, _target: string) => { throw new Error(ErrorCode.updateNotAvailable) })
    handle('update:auto-download', autoDownload, (_event, enabled) => {
      writePrefsPatch({ updates: { ...readUpdatePreferences(readPrefs().updates), autoDownload: enabled } })
      status = { ...status, autoDownload: enabled, revision: (status.revision ?? 0) + 1 }
      broadcast(status)
      return status
    })
    return { active: false, getStatus: () => status, check: () => {}, download: () => {}, install: () => {}, setServerFeed: () => {}, reportSourceError: () => {} }
  }
  if (!app.isPackaged) return inactive('unsupported')
  const pinned = typeof __MONKEYAI_CLIENT_FEED__ === 'undefined' ? null : __MONKEYAI_CLIENT_FEED__
  if (pinned === '' && !options.resolveOfflineFeed) return inactive('unconfigured')
  const override = pinned ?? options.override
  let baseline: string | null = null
  // 会话正在结束：这段时间里拒绝新的安装
  let sessionEnded = false
  try {
    if (options.resolveOfflineFeed) {
      // 定制版不装配任何默认源；每次查版前必须先获得实例离线目录。
    } else if (override) {
      try { baseline = feedUrl(override) } catch { return inactive('error', ErrorCode.invalidUpdateSource) }
      // 与安装包配置一致：差分块逐段请求，兼容 OSS 默认的单段 Range 响应。
      autoUpdater.setFeedURL({ provider: 'generic', url: baseline, useMultipleRangeRequest: false })
    } else {
      const file = join(process.resourcesPath, 'app-update.yml')
      if (!existsSync(file)) return inactive('unconfigured')
      const config = load(readFileSync(file, 'utf8')) as { provider?: string; url?: string } | null
      if (!config?.provider) return inactive('unconfigured')
      if (config.provider === 'generic' && (!config.url || new URL(config.url).hostname === 'updates.monkeyai.example.com')) return inactive('unconfigured')
      if (config.provider === 'generic' && config.url) baseline = config.url
    }
    if (!autoUpdater.isUpdaterActive()) return inactive('unsupported')
  } catch (error) {
    const cause = error as NodeJS.ErrnoException
    return inactive('error', cause.code === 'ERR_INVALID_URL' ? ErrorCode.invalidUpdateSource : cause.message)
  }

  // electron-updater 会识别 deb/rpm；系统包安装可能要提权，留给用户显式点击。
  const typeFile = join(process.resourcesPath, 'package-type')
  const type = process.platform === 'linux' && existsSync(typeFile) ? readFileSync(typeFile, 'utf8').trim() : ''
  const requiresElevation = ['deb', 'rpm', 'pacman'].includes(type)
  let reminder: ReturnType<typeof setTimeout> | undefined
  let reminderAt: number | undefined
  let notified = 0
  let pendingInstall: (() => void) | undefined
  const controller = createUpdateController(autoUpdater, status => {
    broadcast(status)
    const deadline = status.remindAt && status.remindAt > Date.now() ? status.remindAt : undefined
    if (deadline !== reminderAt) {
      clearTimeout(reminder)
      reminderAt = deadline
      if (deadline) {
        reminder = setTimeout(() => { reminderAt = undefined; void controller.check() }, Math.min(deadline - Date.now(), 2 ** 31 - 1))
        reminder.unref()
      }
    }
    // 托盘发起的检查同样带 prompt，但“正在检查”“已是最新”“出错”没有可通知的内容，只让弹窗去讲
    if (status.prompt && status.version && ['available', 'downloaded'].includes(status.state) && status.promptId !== notified && Notification.isSupported() && !BrowserWindow.getAllWindows().some(win => win.isFocused())) {
      notified = status.promptId ?? 0
      const locale = resolveLocale(readPrefs().locale, app.getLocale())
      const copy = updateCopy[locale]
      const body = status.state === 'downloaded' ? copy.downloaded(status.version) : copy.available(status.version)
      try {
        const notification = new Notification({ title: copy.title(productName(locale)), body })
        notification.on('click', () => {
          const win = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
          if (win?.isMinimized()) win.restore()
          if (win) showAppWindow(win)
          win?.focus()
        })
        notification.show()
      } catch {}
    }
  }, requiresElevation, {
    preferences,
    prepareSource: options.resolveOfflineFeed && (async () => {
      const feed = await options.resolveOfflineFeed!()
      if (!feed) return false
      autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl(feed), useMultipleRangeRequest: false })
      return true
    }),
    // Windows 避免关机中途安装；macOS 避免把可能被新版替代的包提前交给无法撤销的原生更新器。
    installOnQuit: process.platform === 'linux',
    restoreDownloadedUpdate: windowsUpdater ? result => windowsUpdater.restoreDownloadedUpdate(result) : undefined,
    // 会话正在结束时同样拒绝：已下载的状态不变，过了宽限期还能再装
    canInstall: () => sessionEnded ? ErrorCode.updateSessionEnding : options.canInstall?.(),
    savePreferences: updates => { writePrefsPatch({ updates }) },
    // NSIS 会终止仍占用安装目录的进程；先走 before-quit，等待 runtime 收尾。
    scheduleInstall: process.platform === 'win32' ? install => {
      pendingInstall = install
      app.quit()
    } : undefined,
  })
  handle('update:status', none, () => controller.getStatus())
  handle('update:check', none, () => controller.check('manual'))
  handle('update:history', none, () => controller.getReleaseHistory())
  handle('update:download', version, (_event, target) => controller.download(target))
  handle('update:skip', version, (_event, target) => controller.skip(target))
  handle('update:remind', version, (_event, target) => controller.remindLater(target))
  handle('update:auto-download', autoDownload, (_event, enabled) => controller.setAutoDownload(enabled))
  handle('update:install', none, () => controller.install())
  let sessionTimer: ReturnType<typeof setTimeout> | undefined
  suspendForSessionEnd = () => {
    if (pendingInstall) console.log('[updater] the scheduled installation is cancelled because the windows session is ending')
    pendingInstall = undefined
    sessionEnded = true
    controller.cancelInstall()
    clearTimeout(sessionTimer)
    sessionTimer = setTimeout(() => {
      sessionEnded = false
      console.log('[updater] the windows session did not end; updates can be installed again')
    }, options.sessionEndGraceMs ?? SESSION_END_GRACE_MS)
    sessionTimer.unref()
  }
  void controller.check()
  const timer = setInterval(() => void controller.check(), CHECK_INTERVAL_MS)
  timer.unref()
  app.once('will-quit', () => {
    // 在 dispose 前同步启动；SDK 会标记安装已触发，后续 quit 不会重复安装。
    const install = pendingInstall
    pendingInstall = undefined
    install?.()
    clearInterval(timer)
    clearTimeout(reminder)
    clearTimeout(sessionTimer)
    controller.dispose()
  })
  // 托盘和兜底对话框的调用都可能来得不是时候（版本对不上、还没下载完），控制器会拒绝，这里咽掉即可。
  // 宿主拒绝（迁移数据位置已排定）是用户需要知道的：托盘没有界面，用原生对话框说明
  return {
    active: true,
    getStatus: () => controller.getStatus(),
    check: () => { void controller.check('reveal') },
    download: () => {
      const { version: target } = controller.getStatus()
      if (target) void controller.download(target).catch(() => {})
    },
    install: () => {
      try {
        controller.install()
      } catch (error) {
        if (!(error instanceof Error) || error.message !== ErrorCode.dataMigrationPending) return
        const copy = updateCopy[resolveLocale(readPrefs().locale, app.getLocale())]
        void dialog.showMessageBox({
          type: 'info',
          message: copy.locationChange,
          detail: copy.installAfterChange,
          buttons: [copy.ok],
          noLink: true,
        }).catch(() => {})
      }
    },
    setServerFeed(feed) {
      try {
        if (feed === null) {
          if (baseline) autoUpdater.setFeedURL({ provider: 'generic', url: baseline, useMultipleRangeRequest: false })
          return
        }
        autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl(feed), useMultipleRangeRequest: false })
      } catch (error) {
        controller.reportSourceError((error as Error).message)
      }
    },
    reportSourceError: message => controller.reportSourceError(message),
  }
}
