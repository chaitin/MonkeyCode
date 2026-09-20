import type { AppUpdater, UpdaterEvents } from 'electron-updater'
import type { UpdateStatus } from '@monkeyai/host-bridge'
import { valid, gt, lte, eq, rcompare } from 'semver'
import { ErrorCode } from '@monkeyai/protocol'

export const REMIND_LATER_MS = 24 * 60 * 60 * 1000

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

export function readUpdatePreferences(value: unknown): UpdatePreferences {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    autoDownload: input.autoDownload === true,
    skippedVersion: typeof input.skippedVersion === 'string' ? input.skippedVersion : undefined,
    remindVersion: typeof input.remindVersion === 'string' ? input.remindVersion : undefined,
    remindAt: typeof input.remindAt === 'number' && Number.isFinite(input.remindAt) ? input.remindAt : undefined,
  }
}

export function normalizeReleaseNotes(value: unknown, range: { currentVersion?: string; targetVersion?: string } = {}): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (!Array.isArray(value)) return undefined
  const current = range.currentVersion && valid(range.currentVersion)
  const target = range.targetVersion && valid(range.targetVersion)
  const notes = new Map<string, string>()
  for (const entry of value) {
    if (!entry || typeof entry.version !== 'string' || typeof entry.note !== 'string' || !entry.note.trim()) continue
    const version = valid(entry.version)
    if (!version || notes.has(version)) continue
    if (target && !lte(version, target)) continue
    if (current && target && (gt(target, current) ? !gt(version, current) : !eq(version, target))) continue
    notes.set(version, entry.note.trim())
  }
  return [...notes].sort(([a], [b]) => rcompare(a, b))
    .map(([version, note]) => `## ${version}\n\n${note}`).join('\n\n---\n\n') || undefined
}

// 用户选择在主进程持久化，关闭窗口、重新登录和重启应用都不会丢失。
export function createUpdateController(
  updater: AppUpdater,
  notify: (status: UpdateStatus) => void,
  requiresElevation = false,
  options: { preferences?: unknown; savePreferences?: (prefs: UpdatePreferences) => void; now?: () => number } = {},
) {
  const base = { installOnQuit: !requiresElevation, requiresElevation }
  const now = options.now ?? Date.now
  let prefs = readUpdatePreferences(options.preferences)
  let status: UpdateStatus = { state: 'idle', revision: 0, autoDownload: prefs.autoDownload, ...base }
  let checking: Promise<UpdateStatus> | null = null
  let downloading: Promise<UpdateStatus> | null = null
  let manualCheck = false
  let disposed = false
  let available = false
  let prompt = false
  let promptId = 0
  let lastOffer = ''
  let release: Pick<UpdateStatus, 'version' | 'releaseNotes'> = {}

  const save = (next: UpdatePreferences) => {
    options.savePreferences?.(next)
    prefs = next
  }
  const captureRelease = (info: { version: string; releaseNotes?: unknown }, keepMissing = false) => {
    const notes = normalizeReleaseNotes(info.releaseNotes, { currentVersion: updater.currentVersion?.version, targetVersion: info.version })
    release = { version: info.version, releaseNotes: keepMissing && notes === undefined && release.version === info.version ? release.releaseNotes : notes }
  }
  const publish = (next: Omit<UpdateStatus, 'revision'>) => {
    if (disposed) return
    status = {
      ...base, ...release, ...next, revision: (status.revision ?? 0) + 1,
      autoDownload: prefs.autoDownload,
      canDownload: available && ['available', 'error'].includes(next.state),
      skipped: Boolean(release.version && prefs.skippedVersion === release.version),
      remindAt: prefs.remindVersion === release.version ? prefs.remindAt : undefined,
      prompt, promptId,
    }
    notify(status)
  }
  const fail = (error: unknown) => publish({ state: 'error', message: error instanceof Error ? error.message : String(error) })
  const offer = () => {
    if (disposed || !release.version || !['available', 'downloaded'].includes(status.state)) return
    if (prefs.skippedVersion === release.version || (prefs.remindVersion === release.version && (prefs.remindAt ?? 0) > now())) return
    if (status.state === 'available' && prefs.autoDownload) {
      void download(release.version).catch(fail)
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
    ['update-available', info => { available = true; captureRelease(info); publish({ state: 'available' }) }],
    ['update-not-available', info => { available = false; captureRelease(info); publish({ state: 'none' }) }],
    ['download-progress', progress => {
      if (status.state !== 'downloading') return
      publish({
        state: 'downloading',
        progress: { percent: Math.max(0, Math.min(100, Number(progress.percent) || 0)), transferred: progress.transferred, total: progress.total, bytesPerSecond: progress.bytesPerSecond },
      })
    }],
    ['update-downloaded', info => {
      if (status.state === 'installing') return
      available = false
      captureRelease(info, true)
      publish({ state: 'downloaded' })
      offer()
    }],
    ['error', fail],
  ]
  // 由本控制器决定何时下载；SDK 自动下载会绕过“跳过”和“稍后提醒”。
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = !requiresElevation
  updater.allowDowngrade = false
  listeners.forEach(([event, listener]) => updater.on(event, listener))

  function download(version: string): Promise<UpdateStatus> {
    if (downloading && version === release.version) return downloading
    if (disposed || version !== release.version || !status.canDownload) return Promise.reject(new Error(ErrorCode.updateNotAvailable))
    save({ ...prefs, skippedVersion: undefined, remindVersion: undefined, remindAt: undefined })
    prompt = false
    publish({ state: 'downloading', progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 } })
    downloading = Promise.resolve().then(() => updater.downloadUpdate()).then(() => status, error => { fail(error); return status })
      .finally(() => { downloading = null })
    return downloading
  }

  return {
    getStatus: () => status,
    check(mode: UpdateCheckMode = 'auto'): Promise<UpdateStatus> {
      // 托盘点完“检查更新”时界面不在用户眼前：提醒从“正在检查”就立起来，弹窗跟着这一次检查走到结果
      //（已是最新、出错也一样要有回执）。提醒记在状态里而不是发一次性事件，窗口刚建出来的渲染进程也能读到。
      const reveal = () => { if (mode !== 'reveal') return false; prompt = true; promptId++; return true }
      const manual = mode !== 'auto'
      if (disposed || ['downloading', 'downloaded', 'installing'].includes(status.state)) {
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
      reveal()
      publish({ state: 'checking' })
      checking = Promise.resolve().then(async () => {
        try {
          const result = await updater.checkForUpdates()
          if (!result) { available = false; publish({ state: 'unsupported' }) }
          if (!manualCheck) offer()
        } catch (error) { fail(error) }
        return status
      }).finally(() => { checking = null })
      return checking
    },
    download,
    skip(version: string) {
      if (disposed || version !== release.version || !status.canDownload) throw new Error(ErrorCode.updateNotAvailable)
      save({ ...prefs, skippedVersion: version, remindVersion: undefined, remindAt: undefined })
      prompt = false
      publish(status)
      return status
    },
    remindLater(version: string) {
      if (disposed || version !== release.version || !(status.canDownload || status.state === 'downloaded')) throw new Error(ErrorCode.updateNotAvailable)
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
      if (status.state === 'installing') return
      if (status.state !== 'downloaded') throw new Error(ErrorCode.updateNotReady)
      prompt = false
      publish({ state: 'installing' })
      setImmediate(() => {
        if (disposed || status.state !== 'installing') return
        try { updater.quitAndInstall(false, true) } catch (error) { fail(error) }
      })
    },
    dispose() {
      disposed = true
      listeners.forEach(([event, listener]) => updater.removeListener(event, listener))
    },
  }
}
