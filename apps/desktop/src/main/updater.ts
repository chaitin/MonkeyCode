/**
 * [INPUT]: 依赖 Electron、发布者配置、更新控制器与可选验签、暂停运行时接口、安装器临时目录策略与剩余空间查询。
 * [OUTPUT]: 导出 setupUpdater 与 UpdaterHandle，供主进程启动更新并接入原生入口；skipInstallOnQuit 供迁移数据位置的重启与系统关机跳过退出安装，
 * 并取消已排队的主动安装与还没启动安装器的受保护安装；UpdaterHandle.quitCancelled 在为安装发起的退出被页面取消时回到已下载。
 * [POS]: 桌面更新的宿主装配层；校验更新源，通用源逐段下载差分块，连接检查与通知。
 * Windows 主动更新等到 will-quit 才启动安装器，复用宿主的退出收尾；安装器拿到与安装目录同卷的临时目录（受保护安装只经参数交给验签进程）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join, win32 } from 'node:path'
import { app, BrowserWindow, dialog, Notification } from 'electron'
import { autoUpdater, type NsisUpdater } from 'electron-updater'
import type { UpdateSecurity } from '../platform'
import { load } from 'js-yaml'
import type { UpdateStatus } from '@monkeyai/host-bridge'
import { createUpdateController, readUpdatePreferences } from './update-controller'
import { flag, handle, liveWindows, none, text } from './ipc'
import { readPrefs, writePrefsPatch } from './prefs'
import { freeSpace } from './data-location'
import { chooseInstallerTemp, installerTempDir, prepareInstallerTemp, sweepInstallerTemp, systemTempDir } from './update-temp'
import { ErrorCode } from '@monkeyai/protocol'

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const INSTALL_CANCELLED = '系统正在关机、注销或即将迁移数据位置，这次不安装更新'
/** 启动后等安装器自己退出、删完它的临时目录，再收拾剩下的 */
const INSTALLER_TEMP_SWEEP_DELAY_MS = 60 * 1000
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
  /** 为安装发起的退出被页面的离开确认取消了：撤掉排队的安装，回到已下载，之后还能再装 */
  quitCancelled(): void
}

/** 已排队、等 will-quit 才启动的主动安装，以及还在验签、没启动安装器的受保护安装；由 setupUpdater 提供取消入口 */
let cancelScheduledInstall: (() => void) | undefined

/**
 * 这次退出不安装已下载的更新：为迁移数据位置而重启时，退出时启动的安装器会结束重启后的迁移窗口；
 * 系统关机或注销时，安装器启动后随即被系统结束，留下装了一半的文件。已排队的主动安装一并取消。
 * 更新包留在缓存里，下次启动由更新控制器重新提供安装。
 */
export function skipInstallOnQuit(): void {
  cancelScheduledInstall?.()
  autoUpdater.autoInstallOnAppQuit = false
}

export interface UpdaterOptions {
  override?: string
  security?: UpdateSecurity
  prepareInstall?: () => Promise<() => void>
  /** 现在不能安装时返回错误码（例如数据位置迁移已排定），安装请求以它拒绝，已下载的状态不变 */
  canInstall?: () => ErrorCode | undefined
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
    return { active: false, getStatus: () => status, check: () => {}, download: () => {}, install: () => {}, quitCancelled: () => {} }
  }
  if (!app.isPackaged) return inactive('unsupported')
  const override = options.override
  let guardedInstall: ((silent: boolean) => Promise<void>) | undefined
  // 安装器的位置：退出前据它的大小判断安装器临时目录放得下；SDK 在这之后就会在退出时安装
  let downloadedFile: string | undefined
  autoUpdater.on('update-downloaded', event => { downloadedFile = event.downloadedFile })
  // 关机、迁移重启之后这次运行不再启动安装器；受保护安装在验签与回收运行时之后还会再查一次
  let installCancelled = false
  const volume = (path: string): number | null => {
    try {
      return statSync(path).dev
    } catch {
      return null
    }
  }
  const realpath = (path: string): string => realpathSync.native(path)
  const installDir = (): string => win32.dirname(app.getPath('exe'))
  /** Windows 上给接下来启动的安装器的环境：TMP、TEMP 换到与安装目录同卷的临时目录（update-temp.ts）；不需要或做不到时返回 null */
  const installerTempEnv = (): Record<string, string> | null => {
    if (process.platform !== 'win32' || !downloadedFile) return null
    try {
      const input = { installDir: installDir(), product: app.getName(), systemTemp: systemTempDir(), installerSize: statSync(downloadedFile).size, volume, realpath, freeSpace }
      const choice = chooseInstallerTemp(input)
      const { env, reason } = prepareInstallerTemp(choice, input)
      const space = choice.dir && choice.free === null ? ', free space unknown' : ''
      console.log(`[updater] installer temp folder: ${env?.TEMP ?? 'system default'} (${reason}${space})`)
      return env
    } catch (error) {
      console.warn(`[updater] could not prepare the installer temp folder: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
  try {
    if (override) {
      const url = new URL(override)
      // 更新包只有 sha512 校验，传输层必须是 HTTPS；只有本机回环地址允许 http，供打包后联调。
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password) throw new Error('更新地址须为 HTTPS URL，且不能包含用户名或密码；本机测试可用 http://127.0.0.1。')
      // 与安装包配置一致：差分块逐段请求，兼容 OSS 默认的单段 Range 响应。
      autoUpdater.setFeedURL({ provider: 'generic', url: url.href, useMultipleRangeRequest: false })
    } else {
      const file = join(process.resourcesPath, 'app-update.yml')
      if (!existsSync(file)) return inactive('unconfigured')
      const config = load(readFileSync(file, 'utf8')) as { provider?: string; url?: string } | null
      if (!config?.provider) return inactive('unconfigured')
      if (config.provider === 'generic' && (!config.url || new URL(config.url).hostname === 'updates.monkeyai.example.com')) return inactive('unconfigured')
    }
    const security = options.security
    if (security) {
      const config = load(readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8')) as { publisherName?: string | string[] }
      const publishers = typeof config?.publisherName === 'string' ? [config.publisherName] : config?.publisherName
      if (!Array.isArray(publishers) || !publishers.length || publishers.some(name => typeof name !== 'string' || !name.trim())) throw new Error('更新发布者名称缺失')
      if (!('verifyUpdateCodeSignature' in autoUpdater) || !options.prepareInstall) throw new Error('受保护的 NSIS 安装入口不可用')
      const nsis = autoUpdater as NsisUpdater
      nsis.verifyUpdateCodeSignature = (_names, file) => security.verify(publishers, file)
      nsis.disableWebInstaller = true
      let downloaded: { file: string; sha512: string } | undefined
      nsis.on('update-downloaded', event => {
        const matching = event.files.filter(file => {
          try { return decodeURIComponent(new URL(file.url, 'https://update.invalid/').pathname).split('/').at(-1) === basename(event.downloadedFile) } catch { return false }
        })
        downloaded = matching.length === 1 ? { file: event.downloadedFile, sha512: matching[0]!.sha512 } : undefined
      })
      guardedInstall = async silent => {
        if (!downloaded) throw new Error('更新缺少已校验的安装文件信息')
        if (installCancelled) throw new Error(INSTALL_CANCELLED)
        let resume: (() => void) | undefined
        // 临时目录只交给验签进程，由它传给安装器；验签期间主进程启动的终端、运行时不受影响
        const env = installerTempEnv() ?? undefined
        try {
          await security.install(publishers, downloaded.file, ['--updated', ...(silent ? ['/S'] : []), '--force-run', ...(nsis.installDirectory ? [`/D=${nsis.installDirectory}`] : [])], downloaded.sha512, async () => {
            // 验签与回收运行时可能要几十秒：期间系统开始关机或排定了迁移，就不再启动安装器
            if (installCancelled) throw new Error(INSTALL_CANCELLED)
            resume = await options.prepareInstall!()
            if (installCancelled) throw new Error(INSTALL_CANCELLED)
          }, env)
          app.quit()
        } catch (error) { resume?.(); throw error }
      }
    }
    if (!autoUpdater.isUpdaterActive()) return inactive('unsupported')
  } catch (error) { return inactive('error', (error as Error).message) }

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
    if (status.prompt && ['available', 'downloaded'].includes(status.state) && status.promptId !== notified && Notification.isSupported() && !BrowserWindow.getAllWindows().some(win => win.isFocused())) {
      notified = status.promptId ?? 0
      const chinese = String(readPrefs().locale ?? app.getLocale()).startsWith('zh')
      const ready = status.state === 'downloaded'
      const body = ready
        ? chinese ? `${status.version} 已下载，打开应用即可重启安装。` : `${status.version} is ready. Open the app to restart and install.`
        : chinese ? `${status.version} 已发布，打开应用查看更新内容。` : `${status.version} is available. Open the app to see what’s new.`
      try {
        const notification = new Notification({ title: chinese ? '百智办公更新' : 'MonkeyAI update', body })
        notification.on('click', () => {
          const win = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
          if (win?.isMinimized()) win.restore()
          win?.show()
          win?.focus()
        })
        notification.show()
      } catch {}
    }
  }, requiresElevation, {
    preferences,
    install: guardedInstall,
    installOnQuit: guardedInstall ? false : undefined,
    canInstall: options.canInstall,
    savePreferences: updates => { writePrefsPatch({ updates }) },
    // NSIS 会终止仍占用安装目录的进程；先走 before-quit，等待 runtime 收尾。
    scheduleInstall: !guardedInstall && process.platform === 'win32' ? install => {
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
  cancelScheduledInstall = () => {
    if (pendingInstall) console.log('[updater] the scheduled installation is cancelled for this quit; it will be offered again on the next start')
    pendingInstall = undefined
    installCancelled = true
  }
  void controller.check()
  const timer = setInterval(() => void controller.check(), CHECK_INTERVAL_MS)
  timer.unref()
  if (process.platform === 'win32') {
    // 上次安装留在安装目录旁边的临时目录：安装器启动的程序就是本进程，等它自己退出后再收拾
    const sweep = setTimeout(() => {
      let location = installDir()
      try {
        location = realpath(location)
      } catch {
        // 与选目录时一样，解不开就按原路径
      }
      void sweepInstallerTemp(installerTempDir(location, app.getName()))
    }, INSTALLER_TEMP_SWEEP_DELAY_MS)
    sweep.unref()
  }
  app.once('will-quit', () => {
    // 在 dispose 前同步启动；SDK 会标记安装已触发，后续 quit 不会重复安装。
    const install = pendingInstall
    pendingInstall = undefined
    // 主动安装在这里启动安装器，退出时的静默安装紧接着在 quit 事件里启动，两者都继承此刻的环境。
    // SDK 只要拿到了安装包就会在退出时安装，不看界面状态（下载完成后复制 blockmap 失败时界面显示出错）。
    // 进程就要退出，这里直接改全局环境
    if (install || (autoUpdater.autoInstallOnAppQuit && downloadedFile)) {
      const env = installerTempEnv()
      if (env) Object.assign(process.env, env)
    }
    install?.()
    clearInterval(timer)
    clearTimeout(reminder)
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
        const chinese = String(readPrefs().locale ?? app.getLocale()).startsWith('zh')
        void dialog.showMessageBox({
          type: 'info',
          message: chinese ? '数据存储位置的迁移会在下次启动时进行' : 'The data location will be moved on the next start',
          detail: chinese ? '请在迁移完成后再安装更新。' : 'Install the update after the move finishes.',
          buttons: [chinese ? '好' : 'OK'],
          noLink: true,
        }).catch(() => {})
      }
    },
    quitCancelled: () => {
      if (!pendingInstall) return
      pendingInstall = undefined
      controller.abortInstall()
      console.log('[updater] the quit for installing the update was cancelled by the page; the update stays downloaded')
    },
  }
}
