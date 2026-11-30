/**
 * [INPUT]: 依赖 electron-updater、版本比较与宿主注入的偏好存取、缓存恢复、退出安装策略、安装调度与安装前置条件。
 * [OUTPUT]: 提供更新控制器、偏好校验与发行说明归一函数；下载和安装前刷新索引，安装请求独占复检至调度，并广播等待状态；更新源错误清掉旧候选。
 * [POS]: 桌面更新状态、提醒与安装策略；宿主决定安装时机，安装器解释 Windows 重启参数。
 * 偏好由宿主持久化，runtime 不参与更新决策。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { AppUpdater, UpdateCheckResult, UpdaterEvents } from 'electron-updater'
import type { ReleaseNote, UpdateStatus } from '@monkeyai/host-bridge'
import { valid, gt, lte, rcompare } from 'semver'
import { ErrorCode } from '@monkeyai/protocol'

export const REMIND_LATER_MS = 24 * 60 * 60 * 1000

/** 发行说明可独立修订；只有版本与安装包身份一致，才能保留已下载状态。 */
function artifactKey(info: UpdateCheckResult['updateInfo']): string {
  const { version, files, path, sha512 } = info
  return JSON.stringify({ version, files, path, sha512 })
}

/**
 * 检查的来源决定结果怎么呈现：
 * - `auto` 后台定时检查，只有值得打扰时才提醒；
 * - `manual` 界面自己发起，发起方已经在展示结果，迟到的回包不能再弹一次；
 * - `reveal` 托盘等界面之外的入口发起，界面不在用户眼前，得由状态把更新弹窗叫出来。
 */
export type UpdateCheckMode = 'auto' | 'manual' | 'reveal'

export interface UpdatePreferences {
  autoDownload: boolean
  skippedVersion?: string
  remindVersion?: string
  remindAt?: number
}

interface UpdateControllerOptions {
  prepareSource?: () => Promise<boolean>
  preferences?: unknown
  installOnQuit?: boolean
  savePreferences?: (prefs: UpdatePreferences) => void
  now?: () => number
  restoreDownloadedUpdate?: (result: UpdateCheckResult) => Promise<void>
  scheduleInstall?: (install: () => void) => void
  canInstall?: () => ErrorCode | undefined
}

export function readUpdatePreferences(value: unknown): UpdatePreferences {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    autoDownload: input.autoDownload === true,
    skippedVersion: typeof input.skippedVersion === 'string' ? input.skippedVersion : undefined,
    remindVersion: typeof input.remindVersion === 'string' ? input.remindVersion : undefined,
    remindAt: typeof input.remindAt === 'number' && Number.isFinite(input.remindAt) ? input.remindAt : undefined,
  }
}

/** 已是最新版本时，更新日志展示最近几个版本；完整历史另走 getReleaseHistory。 */
export const RECENT_RELEASE_NOTES = 5

/** 更新索引里不高于目标版本的全部日志，按版本倒序；旧索引的单版本字符串正文记在目标版本名下。 */
export function releaseHistory(value: unknown, targetVersion?: string): ReleaseNote[] {
  const target = targetVersion && valid(targetVersion)
  if (typeof value === 'string') return target && value.trim() ? [{ version: target, note: value.trim() }] : []
  if (!Array.isArray(value)) return []
  const notes = new Map<string, string>()
  for (const entry of value) {
    if (!entry || typeof entry.version !== 'string' || typeof entry.note !== 'string' || !entry.note.trim()) continue
    const version = valid(entry.version)
    if (!version || notes.has(version)) continue
    if (target && !lte(version, target)) continue
    notes.set(version, entry.note.trim())
  }
  return [...notes].sort(([a], [b]) => rcompare(a, b)).map(([version, note]) => ({ version, note }))
}

export function formatReleaseNotes(notes: ReleaseNote[]): string | undefined {
  return notes.map(({ version, note }) => `## ${version}\n\n${note}`).join('\n\n---\n\n') || undefined
}

/** 升级时展示当前版本之后、目标版本以内的全部日志；已是最新时展示最近几个版本。 */
export function normalizeReleaseNotes(value: unknown, range: { currentVersion?: string; targetVersion?: string } = {}): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  const current = range.currentVersion && valid(range.currentVersion)
  const target = range.targetVersion && valid(range.targetVersion)
  const notes = releaseHistory(value, range.targetVersion)
  return formatReleaseNotes(current && target && gt(target, current)
    ? notes.filter(({ version }) => gt(version, current))
    : notes.slice(0, RECENT_RELEASE_NOTES))
}

// 用户选择在主进程持久化，关闭窗口、重新登录和重启应用都不会丢失。
export function createUpdateController(
  updater: AppUpdater,
  notify: (status: UpdateStatus) => void,
  requiresElevation = false,
  options: UpdateControllerOptions = {},
) {
  const base = { installOnQuit: !requiresElevation && (options.installOnQuit ?? true), requiresElevation }
  const now = options.now ?? Date.now
  let prefs = readUpdatePreferences(options.preferences)
  let status: UpdateStatus = { state: 'idle', revision: 0, autoDownload: prefs.autoDownload, ...base }
  let checking: Promise<UpdateStatus> | null = null
  let downloading: Promise<UpdateStatus> | null = null
  let downloadVersion: string | undefined
  let downloadedArtifact: string | undefined
  let resumeInstallOnQuit = false
  let restoring = false
  let pendingInstallation: object | undefined
  let manualCheck = false
  let disposed = false
  let available = false
  let prompt = false
  let promptId = 0
  let lastOffer = ''
  let release: Pick<UpdateStatus, 'version' | 'releaseNotes'> = {}
  let history: ReleaseNote[] = []

  const save = (next: UpdatePreferences) => {
    options.savePreferences?.(next)
    prefs = next
  }
  const captureRelease = (info: { version: string; releaseNotes?: unknown }, keepMissing = false) => {
    const keep = keepMissing && release.version === info.version
    const notes = normalizeReleaseNotes(info.releaseNotes, { currentVersion: updater.currentVersion?.version, targetVersion: info.version })
    const all = releaseHistory(info.releaseNotes, info.version)
    release = { version: info.version, releaseNotes: keep && notes === undefined ? release.releaseNotes : notes }
    if (!(keep && !all.length)) history = all
  }
  const publish = (next: Omit<UpdateStatus, 'revision'>) => {
    if (disposed) return
    status = {
      ...base, ...release, ...next, revision: (status.revision ?? 0) + 1,
      autoDownload: prefs.autoDownload,
      installPending: Boolean(pendingInstallation),
      canDownload: !pendingInstallation && available && ['available', 'error'].includes(next.state),
      skipped: Boolean(release.version && prefs.skippedVersion === release.version),
      remindAt: prefs.remindVersion === release.version ? prefs.remindAt : undefined,
      prompt, promptId,
    }
    notify(status)
  }
  const invalidateDownloaded = () => {
    downloadedArtifact = undefined
    // SDK 可能仍持有旧安装包；新版就绪前不能由退出钩子安装它。
    resumeInstallOnQuit ||= updater.autoInstallOnAppQuit
    updater.autoInstallOnAppQuit = false
  }
  const fail = (error: unknown) => {
    const keepDownloaded = Boolean(checking && !downloading && downloadedArtifact)
    if (!keepDownloaded) invalidateDownloaded()
    publish({ state: keepDownloaded ? 'downloaded' : 'error', message: error instanceof Error ? error.message : String(error) })
  }
  const cancelInstall = () => {
    if (!pendingInstallation) return
    pendingInstallation = undefined
    publish(downloadedArtifact ? { state: 'downloaded' } : status)
  }
  const offer = () => {
    if (disposed || !release.version || !['available', 'downloaded'].includes(status.state)) return
    if (prefs.skippedVersion === release.version || (prefs.remindVersion === release.version && (prefs.remindAt ?? 0) > now())) return
    if (status.state === 'available' && prefs.autoDownload) {
      void download(release.version, false).catch(fail)
      return
    }
    const key = `${release.version}:${status.state}`
    if (lastOffer === key) return
    lastOffer = key
    prompt = true
    promptId++
    publish(status)
  }
  const listeners: Array<[UpdaterEvents, (...args: any[]) => void]> = [
    ['checking-for-update', () => publish({ state: 'checking' })],
    ['update-available', info => {
      available = true
      captureRelease(info)
      if (downloadedArtifact === artifactKey(info)) {
        available = false
        publish({ state: 'downloaded' })
        return
      }
      invalidateDownloaded()
      // 缓存校验结束前保持 checking，避免手动下载与缓存恢复同时改写 SDK 的下载记录。
      if (!options.restoreDownloadedUpdate) publish({ state: 'available' })
    }],
    ['update-not-available', info => { available = false; invalidateDownloaded(); captureRelease(info); publish({ state: 'none' }) }],
    ['download-progress', progress => {
      if (status.state !== 'downloading') return
      publish({
        state: 'downloading',
        progress: { percent: Math.max(0, Math.min(100, Number(progress.percent) || 0)), transferred: progress.transferred, total: progress.total, bytesPerSecond: progress.bytesPerSecond },
      })
    }],
    ['update-downloaded', info => {
      if (status.state === 'installing' || info.version !== release.version) return
      available = false
      downloadedArtifact = artifactKey(info)
      if (resumeInstallOnQuit && !options.canInstall?.()) updater.autoInstallOnAppQuit = base.installOnQuit
      resumeInstallOnQuit = false
      captureRelease(info, true)
      publish({ state: 'downloaded' })
      if (!restoring) offer()
    }],
    ['error', fail],
  ]
  // 由本控制器决定何时下载；SDK 自动下载会绕过“跳过”和“稍后提醒”。
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = base.installOnQuit
  updater.allowDowngrade = false
  listeners.forEach(([event, listener]) => updater.on(event, listener))

  function download(version: string, refresh = true): Promise<UpdateStatus> {
    if (downloading && (version === downloadVersion || version === release.version)) return downloading
    if (disposed || version !== release.version || !status.canDownload) return Promise.reject(new Error(ErrorCode.updateNotAvailable))
    try { save({ ...prefs, skippedVersion: undefined, remindVersion: undefined, remindAt: undefined }) }
    catch (error) { fail(error); return Promise.resolve(status) }
    prompt = false
    downloadVersion = version
    // 先占住整个检查与下载操作；重复点击及后台检查不能替换 SDK 的下载目标。
    const checked = refresh ? check('manual') : Promise.resolve(status)
    downloading = checked.then(async () => {
      if (disposed || !status.canDownload || (refresh && status.state !== 'available')) return status
      invalidateDownloaded()
      publish({ state: 'downloading', progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 } })
      await updater.downloadUpdate()
      return status
    }).catch(error => { fail(error); return status })
      .finally(() => { downloading = null; downloadVersion = undefined })
    return downloading
  }

  function check(mode: UpdateCheckMode = 'auto', installation?: object): Promise<UpdateStatus> {
    // 托盘点完“检查更新”时界面不在用户眼前：提醒从“正在检查”就立起来，弹窗跟着这一次检查走到结果
    //（已是最新、出错也一样要有回执）。提醒记在状态里而不是发一次性事件，窗口刚建出来的渲染进程也能读到。
    const reveal = () => { if (mode !== 'reveal') return false; prompt = true; promptId++; return true }
    const manual = mode !== 'auto'
    if (installation && (disposed || pendingInstallation !== installation)) return Promise.resolve(status)
    // 复检结束到安装入队之间仍属于同一次安装，其他入口只能加入，不能改写结果。
    if (pendingInstallation && pendingInstallation !== installation) {
      if (reveal()) publish(status)
      return checking ?? Promise.resolve(status)
    }
    if (disposed || downloading || ['downloading', 'installing'].includes(status.state)) {
      if (!manual) offer()
      else if (reveal()) publish(status)
      return Promise.resolve(status)
    }
    if (checking) {
      manualCheck ||= manual
      if (reveal()) publish(status)
      return checking
    }
    manualCheck = manual
    prompt = false
    available = false
    reveal()
    publish({ state: 'checking' })
    checking = Promise.resolve().then(async () => {
      try {
        if (options.prepareSource) {
          // 无法确认离线源时，连上次的下载候选也不能沿用或在退出时安装。
          let allowed = false
          try { allowed = await options.prepareSource() } finally {
            if (!allowed) {
              available = false
              release = {}
              history = []
              invalidateDownloaded()
            }
          }
          if (!allowed || disposed) { publish({ state: 'unconfigured' }); return status }
        }
        const result = await updater.checkForUpdates()
        if (disposed) return status
        if (!result) { available = false; invalidateDownloaded(); publish({ state: 'unsupported' }) }
        else if (available && options.restoreDownloadedUpdate && !disposed) {
          restoring = true
          try { await options.restoreDownloadedUpdate(result) } finally { restoring = false }
          if (available) publish({ state: 'available' })
        }
        if (!manualCheck) offer()
      } catch (error) {
        fail(error)
        // 已下载的包不依赖联网才能提醒；复检失败仍应兑现到期的稍后提醒。
        if (!manualCheck && status.state === 'downloaded') offer()
      }
      return status
    }).finally(() => { checking = null })
    return checking
  }

  return {
    /** 更新源发现失败：清掉上一台服务器留下的候选，界面显示可读的配置错误。 */
    reportSourceError(message: string) {
      available = false
      release = {}
      history = []
      prompt = false
      publish({ state: 'error', message })
    },
    getStatus: () => status,
    getReleaseHistory: () => history,
    check: (mode: UpdateCheckMode = 'auto') => check(mode),
    download: (version: string) => download(version),
    skip(version: string) {
      if (disposed || version !== release.version || !status.canDownload) throw new Error(ErrorCode.updateNotAvailable)
      save({ ...prefs, skippedVersion: version, remindVersion: undefined, remindAt: undefined })
      prompt = false
      publish(status)
      return status
    },
    remindLater(version: string) {
      if (disposed || pendingInstallation || version !== release.version || !(status.canDownload || status.state === 'downloaded')) throw new Error(ErrorCode.updateNotAvailable)
      save({ ...prefs, skippedVersion: undefined, remindVersion: version, remindAt: now() + REMIND_LATER_MS })
      lastOffer = ''
      prompt = false
      publish(status)
      return status
    },
    setAutoDownload(enabled: boolean) {
      if (typeof enabled !== 'boolean') throw new Error(ErrorCode.invalidUpdatePreference)
      save({ ...prefs, autoDownload: enabled })
      publish(status)
      return status
    },
    install() {
      if (pendingInstallation || status.state === 'installing') return
      if (status.state !== 'downloaded') throw new Error(ErrorCode.updateNotReady)
      // 宿主此刻不能退出安装（数据位置迁移已排定）：拒绝这一次，保留已下载的状态，之后还能再装
      const blocked = options.canInstall?.()
      if (blocked) throw new Error(blocked)
      const request = {}
      pendingInstallation = request
      prompt = false
      publish(status)
      // “立即更新”可能比后台定时器早到；先刷新索引，发现新版则留在应用中展示或下载新版。
      const validation = downloading ? downloading.then(() => check('manual', request)) : check('manual', request)
      const canStart = () => {
        if (disposed || pendingInstallation !== request || status.state !== 'installing') return false
        if (!options.canInstall?.()) return true
        cancelInstall()
        return false
      }
      setImmediate(() => {
        void validation.then(() => {
          if (disposed || pendingInstallation !== request) return
          if (status.state !== 'downloaded') {
            pendingInstallation = undefined
            publish(status)
            offer()
            return
          }
          publish({ state: 'installing' })
          const install = () => {
            // 保留现代安装器的主动更新参数：静默安装，装完自动打开
            try {
              if (!canStart()) return
              pendingInstallation = undefined
              publish({ state: 'installing' })
              updater.quitAndInstall(true, true)
            } catch (error) { pendingInstallation = undefined; fail(error) }
          }
          try {
            if (!canStart()) return
            if (options.scheduleInstall) options.scheduleInstall(install)
            else install()
          } catch (error) { pendingInstallation = undefined; fail(error) }
        })
      })
    },
    cancelInstall,
    dispose() {
      disposed = true
      pendingInstallation = undefined
      listeners.forEach(([event, listener]) => updater.removeListener(event, listener))
    },
  }
}
