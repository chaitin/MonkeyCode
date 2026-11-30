/**
 * [INPUT]: 依赖 Electron 窗口、对话框与主题，位置记录、迁移文件操作和设备语言匹配与迁移词表。
 * [OUTPUT]: 导出 runMigration 与 runRecovery：迁移模式显示进度并复制数据、切换位置；位置不可用时让用户重试、重新指定或改用默认位置，
 *           重试后按最新磁盘与位置记录展示恢复选项，恢复确认按平台说明可用的设置入口，决定记入实际使用的数据目录。relaunchApp 报告是否已请求重启，失败时提示手动打开。
 * [POS]: 两种特殊启动模式的装配（docs/DATA-LOCATION-PLAN.md）；不拉起运行时、托盘和主窗口，结束时重启应用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme } from 'electron'
import { ErrorCode, errorCode } from '@monkeyai/protocol'
import {
  backupLocationRecord,
  checkExistingData,
  describeDataError,
  readMarker,
  reservedLocations,
  resolveStartup,
  samePath,
  writeLocationRecord,
  writeMarker,
  type LocationRecord,
  type Startup,
} from './data-location'
import { migrationFailureCode, performMigration, type MigrationOutcome, type MigrationPaths, type TransferProgress } from './data-transfer'
import { desktopLanguageDirection, type DesktopLocale } from '@monkeyai/host-bridge'
import { dataStartupLocale, preferenceDirectory, showDataStartupError } from './data-startup'
import { migrationCopy } from './migration-copy'
import { writeLog } from './logging'

type MigrateStartup = Extract<Startup, { kind: 'migrate' }>
type RecoverStartup = Extract<Startup, { kind: 'recover' }>

export interface SpecialStartupPaths extends MigrationPaths {
  /** 恢复界面重试解析时要用的临时目录 */
  recoveryDir: string
}

/**
 * 重启应用。AppImage 里的可执行文件在临时挂载点下，本进程一退出就卸载，按它重启会失败：
 * 改用原 AppImage 文件路径（与 secure-storage-dialog 的做法一致）。
 */
export function relaunchApp(locale?: DesktopLocale): boolean {
  try {
    const appImage = process.env.APPIMAGE
    if (app.isPackaged && appImage) app.relaunch({ execPath: appImage, args: process.argv.slice(1) })
    else app.relaunch()
    return true
  } catch (error) {
    writeLog('error', 'main', `[data-location] relaunch failed: ${describeDataError(error)}`)
    showDataStartupError(locale ?? dataStartupLocale(app.getPath('userData')), 'restartFailed', error)
    return false
  }
}

// 进度页的取消按钮靠改页面标题通知主进程：页面没有 preload；window.close() 会直接销毁窗口而不触发 close 事件
const CANCEL_TITLE_PREFIX = 'monkeyai:cancel:'

function formatBytes(bytes: number, locale: DesktopLocale): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const precision = unit === 0 ? 0 : 1
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: units[unit], unitDisplay: 'short', minimumFractionDigits: precision, maximumFractionDigits: precision,
  }).format(value)
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** 进度页是一段内联 HTML：不需要 preload，主进程用 executeJavaScript 推进度，取消按钮触发窗口的 close */
function progressPage(locale: DesktopLocale, heading: string, { from, to, mode }: MigrateStartup['pending']): string {
  const text = migrationCopy[locale]
  const dark = nativeTheme.shouldUseDarkColors
  const [background, foreground, muted, track, accent] = dark ? ['#171717', '#fafafa', '#a3a3a3', '#262626', '#fafafa'] : ['#ffffff', '#0a0a0a', '#737373', '#e5e5e5', '#171717']
  return `<!doctype html><html lang="${locale}" dir="${desktopLanguageDirection(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(heading)}</title>
<style>
  html, body { margin: 0; height: 100%; background: ${background}; color: ${foreground}; font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; -webkit-user-select: none; user-select: none; }
  main { box-sizing: border-box; height: 100%; padding: 20px 24px; display: flex; flex-direction: column; gap: 10px; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; }
  .track { height: 6px; border-radius: 3px; background: ${track}; overflow: hidden; }
  .bar { height: 100%; width: 0; background: ${accent}; transition: width 120ms linear; }
  .muted { color: ${muted}; }
  .paths { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; font-size: 12px; }
  .paths span:nth-child(even) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  footer { margin-top: auto; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  button { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid ${track}; background: transparent; color: ${foreground}; }
  button:disabled { opacity: .4; }
</style></head><body><main>
  <h1>${escapeHtml(heading)}</h1>
  <div id="status">${escapeHtml(mode === 'copy' ? text.preparing : text.adopting)}</div>
  <div class="track"><div class="bar" id="bar"></div></div>
  <div class="muted" id="detail">&nbsp;</div>
  <div class="paths muted"><span>${escapeHtml(text.from)}</span><span dir="auto" title="${escapeHtml(from)}">${escapeHtml(from)}</span><span>${escapeHtml(text.to)}</span><span dir="auto" title="${escapeHtml(to)}">${escapeHtml(to)}</span></div>
  <footer><span class="muted">${escapeHtml(text.hint)}</span><button id="cancel"${mode === 'copy' ? '' : ' hidden disabled'}>${escapeHtml(text.cancel)}</button></footer>
</main><script>
  window.render = function (state) {
    document.getElementById('status').textContent = state.status
    document.getElementById('bar').style.width = state.percent + '%'
    document.getElementById('detail').textContent = state.detail || '\\u00a0'
    document.getElementById('cancel').disabled = !state.cancellable
  }
  document.getElementById('cancel').addEventListener('click', function () { document.title = '${CANCEL_TITLE_PREFIX}' + Date.now() })
</script></body></html>`
}

interface ProgressState {
  status: string
  percent: number
  detail: string
  cancellable: boolean
}

/** 迁移的结果另记一份到最终数据目录的 logs/：迁移窗口的日志在临时目录里，下次启动就被清掉 */
function recordOutcome(dir: string, lines: string[]): void {
  try {
    mkdirSync(join(dir, 'logs'), { recursive: true })
    appendFileSync(join(dir, 'logs', 'data-migration.log'), lines.map((line) => `${new Date().toISOString()} ${line}\n`).join(''), { mode: 0o600 })
  } catch {
    // 只用于排查，写不进去不影响结果
  }
}

/** 迁移模式：复制或直接使用目标数据，写回位置记录后重启；无论成败都不在这里拉起业务 */
export function runMigration(startup: MigrateStartup, paths: SpecialStartupPaths): void {
  if (!app.requestSingleInstanceLock()) {
    // 多半是另一个迁移窗口已经开着；拿不到锁的原因记下来，文件系统不支持锁时也查得到
    writeLog('warn', 'main', `[data-location] migration mode could not get the single-instance lock under ${startup.userData}; quitting`)
    app.quit()
    return
  }
  const { pending } = startup
  const locale = dataStartupLocale(pending.from)
  let window: BrowserWindow | null = null
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  void app.whenReady().then(async () => {
    const number = new Intl.NumberFormat(locale)
    const text = migrationCopy[locale]
    // 直接使用已有数据、重新开始都不复制，只是切换位置
    const failed = pending.mode === 'copy' ? text.failedMessage : text.switchFailed
    const heading = pending.mode === 'copy' ? text.title : text.switchTitle
    const win = new BrowserWindow({
      width: 560,
      height: 260,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: heading,
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#171717' : '#ffffff',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    window = win
    win.setMenu(null)
    // 进度页之外哪里也不去：拖进来的文件、页面里的链接都不导航
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.once('ready-to-show', () => win.show())
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(progressPage(locale, heading, pending))}`)

    const controller = new AbortController()
    let state: ProgressState = { status: pending.mode === 'copy' ? text.preparing : text.adopting, percent: 0, detail: '', cancellable: pending.mode === 'copy' }
    let finished = false
    const render = () => {
      if (win.isDestroyed()) return
      win.setProgressBar(state.percent / 100)
      void win.webContents.executeJavaScript(`window.render && window.render(${JSON.stringify(state)})`, true).catch(() => {})
    }
    const timer = setInterval(render, 150)
    win.webContents.on('did-finish-load', render)
    let asking = false
    const askToCancel = () => {
      if (!state.cancellable || controller.signal.aborted || asking) return
      asking = true
      void dialog.showMessageBox(win, { type: 'question', message: text.cancelMessage, detail: text.cancelDetail, buttons: [text.keepGoing, text.cancel], defaultId: 0, cancelId: 0, noLink: true }).then(({ response }) => {
        asking = false
        if (response === 1) controller.abort()
      })
    }
    // 取消按钮、关窗口和退出应用（macOS 的 Cmd+Q）都先问是否取消：中途退出会留下复制了一半的目标，下次启动还得重来
    win.on('page-title-updated', (event, title) => {
      if (!title.startsWith(CANCEL_TITLE_PREFIX)) return
      event.preventDefault()
      askToCancel()
    })
    win.on('close', (event) => {
      if (finished) return
      event.preventDefault()
      askToCancel()
    })
    // 窗口被别的途径销毁（没有经过上面的询问）：没人看着了，按取消处理，原数据不动
    win.on('closed', () => {
      if (!finished) controller.abort()
    })
    app.on('before-quit', (event) => {
      if (finished) return
      event.preventDefault()
      askToCancel()
    })
    const onProgress = (progress: TransferProgress) => {
      if (progress.phase === 'wait') {
        state = { status: text.waiting, percent: 0, detail: '', cancellable: true }
        return
      }
      const ratio = progress.phase === 'verify' ? progress.files / Math.max(progress.totalFiles, 1) : progress.totalBytes > 0 ? progress.bytes / progress.totalBytes : progress.files / Math.max(progress.totalFiles, 1)
      state = {
        status: progress.phase === 'verify' ? text.verifying : text.copying,
        percent: Math.min(100, Math.round(ratio * 100)),
        detail: text.progress(
          number.format(progress.files), number.format(progress.totalFiles),
          formatBytes(progress.phase === 'verify' ? progress.totalBytes : progress.bytes, locale), formatBytes(progress.totalBytes, locale),
        ),
        cancellable: progress.phase === 'copy',
      }
    }

    writeLog('info', 'main', `[data-location] migration started: ${pending.mode} ${pending.from} -> ${pending.to}`)
    let outcome: MigrationOutcome
    try {
      outcome = await performMigration(pending, startup.record, paths, { signal: controller.signal, onProgress })
    } catch (error) {
      // performMigration 自己兜住了复制与记录的错误；走到这里说明连收尾都没做完，位置记录按没写进去处理
      outcome = { record: startup.record, error, recordError: error }
    }
    state = { ...state, status: text.finishing, percent: outcome.error ? state.percent : 100, cancellable: false }
    render()
    clearInterval(timer)
    const code = outcome.error === undefined ? null : migrationFailureCode(pending.mode, outcome.error)
    const summary = code ? `migration failed (${code}): ${pending.from} -> ${pending.to}: ${describeDataError(outcome.error)}` : `migration finished: ${pending.mode} ${pending.from} -> ${pending.to}${outcome.report ? ` (${outcome.report.files} files, ${outcome.report.bytes} bytes, ${outcome.report.skippedLinks.length} links skipped)` : ''}`
    writeLog(code ? 'error' : 'info', 'main', `[data-location] ${summary}`)
    if (outcome.recordError !== undefined) {
      // 位置记录写不进去：pending 还在，重启只会再进一次迁移。说明原因后退出，腾出空间再打开时迁移会重新开始
      writeLog('error', 'main', `[data-location] could not update the location record: ${describeDataError(outcome.recordError)}`)
      recordOutcome(pending.from, [summary, `could not update the location record: ${describeDataError(outcome.recordError)}`])
      if (!win.isDestroyed()) await dialog.showMessageBox(win, { type: 'error', message: failed, detail: text.recordFailed(paths.locationFile), buttons: [text.ok], noLink: true })
      finished = true
      app.exit(1)
      return
    }
    // 回滚没删干净：半截副本带着未完成标识留着，不会被当成数据，下次正常启动接着删
    const rollback = outcome.rollbackError === undefined ? [] : [`rollback incomplete, will retry on next start: ${describeDataError(outcome.rollbackError)}`]
    if (rollback.length) writeLog('warn', 'main', `[data-location] ${rollback[0]}`)
    recordOutcome(code ? pending.from : pending.to, [summary, ...rollback, ...(outcome.report?.skippedLinks.map((link) => `skipped link: ${link}`) ?? [])])
    if (code && code !== ErrorCode.dataLocationCancelled && !win.isDestroyed()) {
      const reason = text.reasons[code] ?? text.rejected[code] ?? text.checkStorage
      await dialog.showMessageBox(win, { type: 'error', message: failed, detail: text.failedDetail(reason), buttons: [text.ok], noLink: true })
    }
    finished = true
    app.exit(relaunchApp(locale) ? 0 : 1)
  }).catch((error) => {
    // 窗口都没建起来之类的意外：不带着半截状态停在后台，原数据没动，下次启动会重新进入迁移
    writeLog('error', 'main', `[data-location] migration window failed: ${describeDataError(error)}`)
    showDataStartupError(locale, 'switchFailed', error)
    app.exit(1)
  })
}

/** 位置不可用：不建空目录，问用户怎么办；选定之后写回记录并重启 */
export function runRecovery(startup: RecoverStartup, paths: SpecialStartupPaths): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  const { defaultDir } = paths
  let current = startup
  let locale = dataStartupLocale(preferenceDirectory(current, defaultDir))
  void app.whenReady().then(async () => {
    const restart = () => {
      app.exit(relaunchApp(locale) ? 0 : 1)
    }
    // 待删的旧数据登记着“迁到哪里之后才删”：换到别处后它们不会被执行，旧数据保留
    const save = (next: LocationRecord) => {
      if (current.reason === 'invalid') backupLocationRecord(paths.locationFile)
      writeLocationRecord(paths.locationFile, next)
    }
    let previousWarning: string | undefined
    for (;;) {
      const text = migrationCopy[locale]
      const base: LocationRecord = current.record ?? { version: 1 }
      const dir = current.dataDir ?? ''
      // 删到一半的正是默认位置时，“使用默认位置”就是再挪一次，和重试一样，不再单独列出
      const defaultBroken = current.reason === 'deleting' && samePath(dir, defaultDir)
      const message = { invalid: text.invalid, missing: text.missing(dir), mismatch: text.mismatch(dir), deleting: text.deleting(dir) }[current.reason]
      const detail = current.reason !== 'deleting' ? text.recoveryDetail : defaultBroken ? text.deletingDefaultDetail : text.deletingDetail
      const actions = defaultBroken ? (['retry', 'choose', 'quit'] as const) : (['retry', 'choose', 'useDefault', 'quit'] as const)
      const unavailable = `data location unavailable (${current.reason}): ${current.dataDir ?? '-'}`
      if (unavailable !== previousWarning) {
        writeLog('warn', 'main', `[data-location] ${unavailable}`)
        previousWarning = unavailable
      }
      // 恢复界面的日志在它自己的临时目录里，下次正常启动就删了：用户的决定另记到接下来要用的数据目录
      const note = (target: string, decision: string) => recordOutcome(target, [`${unavailable}; ${decision}`])
      const { response } = await dialog.showMessageBox({ type: 'warning', title: text.unavailableTitle, message, detail, buttons: actions.map((action) => text[action]), defaultId: 0, cancelId: actions.length - 1, noLink: true })
      const action = actions[response] ?? 'quit'
      if (action === 'retry') {
        const next = resolveStartup({ defaultDir, file: paths.locationFile, recoveryDir: paths.recoveryDir })
        if (next.kind === 'recover') {
          current = next
          locale = dataStartupLocale(preferenceDirectory(current, defaultDir))
          continue
        }
        if (next.kind === 'normal') note(next.userData, 'available again after retrying')
        return restart()
      }
      if (action === 'choose') {
        const picked = await dialog.showOpenDialog({ properties: ['openDirectory'] })
        const chosen = picked.canceled ? undefined : picked.filePaths[0]
        if (!chosen) continue
        // 和设置里直接使用已有数据一样把关：保留位置里的数据（比如恢复用的临时目录）下次正常启动就会被删掉，写不进去的切过去也用不了
        try {
          checkExistingData(chosen, reservedLocations({ exe: app.getPath('exe'), temp: app.getPath('temp'), platform: process.platform, locationFile: paths.locationFile, recoveryDir: paths.recoveryDir }))
        } catch (error) {
          const code = errorCode(error) ?? ErrorCode.dataLocationNotData
          await dialog.showMessageBox({ type: 'error', message: text.rejected[code] ?? text.notData, ...(code === ErrorCode.dataLocationNotData ? { detail: text.notDataDetail } : {}), buttons: [text.ok], noLink: true })
          continue
        }
        const marker = readMarker(chosen) ?? writeMarker(chosen)
        const { dataDir: _dataDir, dataId: _dataId, ...rest } = base
        save({ ...rest, ...(samePath(chosen, defaultDir) ? {} : { dataDir: chosen }), dataId: marker.dataId })
        note(chosen, `switched to ${chosen}`)
        return restart()
      }
      if (action === 'useDefault') {
        const detail = text.useDefaultDetail(defaultDir)
        const confirm = await dialog.showMessageBox({
          type: 'warning', message: text.useDefaultMessage,
          detail: process.platform === 'win32' ? detail + '\n\n' + text.switchBackInSettings : detail,
          buttons: [text.back, text.useDefault], defaultId: 0, cancelId: 0, noLink: true,
        })
        if (confirm.response !== 1) continue
        const { dataDir: _dataDir, dataId: _dataId, ...rest } = base
        save(rest)
        note(defaultDir, `switched to the default location ${defaultDir}`)
        return restart()
      }
      app.exit(0)
      return
    }
  }).catch((error) => {
    // 写不进位置记录（系统盘满）之类：说明原因后退出，不停在没有窗口的后台
    writeLog('error', 'main', `[data-location] recovery failed: ${describeDataError(error)}`)
    showDataStartupError(locale, 'recoveryFailed', error)
    app.exit(1)
  })
}
