/**
 * [INPUT]: 依赖 Electron 窗口、对话框与主题，位置记录、迁移文件操作和原生语言解析。
 * [OUTPUT]: 导出 runMigration 与 runRecovery：迁移模式显示进度并复制数据、切换位置；位置不可用时让用户重试、重新指定或改用默认位置，
 *           决定记进接下来要用的数据目录的迁移日志；relaunchApp 统一重启入口。
 * [POS]: 两种特殊启动模式的装配（docs/DATA-LOCATION-PLAN.md）；不拉起运行时、托盘和主窗口，结束时重启应用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme } from 'electron'
import { ErrorCode, errorCode } from '@monkeyai/protocol'
import {
  backupLocationRecord,
  checkExistingData,
  looksLikeData,
  readMarker,
  reservedLocations,
  resolveStartup,
  samePath,
  writeLocationRecord,
  writeMarker,
  type LocationRecord,
  type Startup,
} from './data-location'
import { performMigration, type MigrationOutcome, type MigrationPaths, type TransferProgress } from './data-transfer'
import { resolveLocale, type Locale } from './locale'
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
export function relaunchApp(): void {
  const appImage = process.env.APPIMAGE
  if (app.isPackaged && appImage) app.relaunch({ execPath: appImage, args: process.argv.slice(1) })
  else app.relaunch()
}

// 进度页的取消按钮靠改页面标题通知主进程：页面没有 preload；window.close() 会直接销毁窗口而不触发 close 事件
const CANCEL_TITLE_PREFIX = 'monkeyai:cancel:'

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

const TEXT = {
  'zh-CN': {
    title: '正在迁移 MonkeyAI 数据',
    switchTitle: '正在切换 MonkeyAI 数据位置',
    preparing: '正在准备…',
    waiting: '正在等待上一个 MonkeyAI 完全退出…',
    copying: '正在复制数据',
    verifying: '正在核对复制结果',
    adopting: '正在切换到所选位置…',
    finishing: '正在完成…',
    progress: (files: number, totalFiles: number, bytes: number, totalBytes: number) => `${files} / ${totalFiles} 个文件 · ${formatBytes(bytes)} / ${formatBytes(totalBytes)}`,
    from: '原位置',
    to: '新位置',
    hint: '迁移期间请不要拔出存储设备或关机，完成后 MonkeyAI 会自动重新打开。',
    cancel: '取消迁移',
    cancelMessage: '取消迁移？',
    cancelDetail: '已经复制的内容会被删除，数据仍保留在原位置。',
    keepGoing: '继续迁移',
    failedMessage: '数据迁移没有完成',
    failedDetail: (reason: string) => `${reason}\n\n数据仍在原位置，MonkeyAI 将从原位置重新打开。`,
    recordFailed: (dir: string) => `无法更新数据位置记录：${dir}\n\n系统盘可能已满，或者没有写入权限。数据仍在原位置，MonkeyAI 将退出；腾出空间后重新打开，迁移会重新开始。`,
    reasons: {
      [ErrorCode.dataLocationVerifyFailed]: '复制后的文件与原文件不一致。',
      [ErrorCode.dataLocationNotData]: '所选文件夹不是 MonkeyAI 的数据文件夹。',
      [ErrorCode.dataLocationCopyFailed]: '复制文件时出错，可能是目标磁盘空间不足或文件被占用。',
      [ErrorCode.dataLocationInUse]: '上一个 MonkeyAI 迟迟没有退出，原位置的数据仍在被使用。',
      [ErrorCode.dataLocationNotEmpty]: '新位置里出现了其他文件（确认之后放进去的），为了不动它们，迁移没有进行。',
      [ErrorCode.dataLocationBusy]: '新位置是一份正在删除或删到一半的旧数据。',
      [ErrorCode.dataLocationNested]: '新位置和当前数据文件夹互相包含。',
      [ErrorCode.dataLocationUnavailable]: '新位置在重启后找不到了。',
    } as Record<string, string>,
    ok: '确定',
    unavailableTitle: 'MonkeyAI 数据不可用',
    missing: (dir: string) => `找不到数据文件夹：${dir}`,
    mismatch: (dir: string) => `${dir} 里不是之前使用的 MonkeyAI 数据。`,
    deleting: (dir: string) => `${dir} 里的数据不完整（之前删到一半，或者没有复制完），已经不能使用。`,
    rejected: {
      [ErrorCode.dataLocationNotData]: '所选文件夹不是 MonkeyAI 的数据文件夹。',
      [ErrorCode.dataLocationReserved]: '这个位置不能存放数据（安装目录、系统临时目录，或 MonkeyAI 自己存放位置记录的文件夹），放在这里会被清掉。',
      [ErrorCode.dataLocationNotWritable]: '没有权限写入这个文件夹。如果它是重装系统或换电脑之前建的，需要先在文件夹属性里取得访问权限。',
      [ErrorCode.dataLocationUnsupported]: '这个磁盘的文件系统不支持 MonkeyAI 的数据（不能建立符号链接）。',
      [ErrorCode.dataLocationNetwork]: '不支持网络位置，请选择本机磁盘上的文件夹。',
      [ErrorCode.dataLocationBusy]: '这个文件夹里的数据之前删到一半，已经不能使用。',
    } as Record<string, string>,
    deletingDetail: '可以重新指定数据文件夹，或改用默认位置。',
    deletingDefaultDetail: '要先把这份残缺的数据挪开、删掉，MonkeyAI 才能从默认位置用一份新数据启动，但现在挪不动（可能有程序正在使用其中的文件，或者系统盘已满）。请处理后重试，或者重新指定数据文件夹。',
    invalid: '无法读取数据位置记录，暂时不能确定数据在哪里。',
    recoveryDetail: '如果数据放在移动硬盘或其他磁盘上，请连接后重试。也可以重新指定数据文件夹，或改用默认位置。',
    retry: '重试',
    choose: '重新指定…',
    useDefault: '使用默认位置',
    quit: '退出',
    notData: '所选文件夹不是 MonkeyAI 的数据文件夹。',
    notDataDetail: '请选择之前存放 MonkeyAI 数据的文件夹。',
    useDefaultMessage: '改用默认位置？',
    useDefaultDetail: (dir: string) => `MonkeyAI 将从默认位置启动：${dir}\n\n这里看不到原位置的数据。原位置恢复后，可以在「设置 → 存储」里重新指回去。`,
    back: '返回',
  },
  'en-US': {
    title: 'Moving MonkeyAI data',
    switchTitle: 'Switching the MonkeyAI data location',
    preparing: 'Preparing…',
    waiting: 'Waiting for the previous MonkeyAI to quit…',
    copying: 'Copying data',
    verifying: 'Checking the copied files',
    adopting: 'Switching to the selected folder…',
    finishing: 'Finishing…',
    progress: (files: number, totalFiles: number, bytes: number, totalBytes: number) => `${files} / ${totalFiles} files · ${formatBytes(bytes)} / ${formatBytes(totalBytes)}`,
    from: 'From',
    to: 'To',
    hint: 'Keep the drive connected and the computer on. MonkeyAI reopens when the move is done.',
    cancel: 'Cancel',
    cancelMessage: 'Cancel the move?',
    cancelDetail: 'Files copied so far are deleted. Your data stays in the original folder.',
    keepGoing: 'Keep Moving',
    failedMessage: 'The data move did not finish',
    failedDetail: (reason: string) => `${reason}\n\nYour data is still in the original folder. MonkeyAI will reopen from there.`,
    recordFailed: (dir: string) => `The data location record could not be updated: ${dir}\n\nThe system drive may be full, or MonkeyAI cannot write there. Your data is still in the original folder. MonkeyAI will quit; free up space and open it again to restart the move.`,
    reasons: {
      [ErrorCode.dataLocationVerifyFailed]: 'The copied files do not match the originals.',
      [ErrorCode.dataLocationNotData]: 'The selected folder does not contain MonkeyAI data.',
      [ErrorCode.dataLocationCopyFailed]: 'A file could not be copied. The drive may be full or a file may be in use.',
      [ErrorCode.dataLocationInUse]: 'The previous MonkeyAI did not quit, so the data in the original folder is still in use.',
      [ErrorCode.dataLocationNotEmpty]: 'Other files appeared in the new location after you confirmed. To leave them untouched, the move did not start.',
      [ErrorCode.dataLocationBusy]: 'The new location holds old data that is being deleted or was only partly deleted.',
      [ErrorCode.dataLocationNested]: 'The new location and the current data folder contain each other.',
      [ErrorCode.dataLocationUnavailable]: 'The new location could not be found after the restart.',
    } as Record<string, string>,
    ok: 'OK',
    unavailableTitle: 'MonkeyAI data is unavailable',
    missing: (dir: string) => `The data folder cannot be found: ${dir}`,
    mismatch: (dir: string) => `${dir} does not contain the MonkeyAI data used before.`,
    deleting: (dir: string) => `The data in ${dir} is incomplete (it was partly deleted or not fully copied) and can no longer be used.`,
    rejected: {
      [ErrorCode.dataLocationNotData]: 'The selected folder does not contain MonkeyAI data.',
      [ErrorCode.dataLocationReserved]: 'Data cannot be kept here (the app installation folder, the system temporary folder, or the folder that holds the data location record); it would be removed.',
      [ErrorCode.dataLocationNotWritable]: 'MonkeyAI cannot write to this folder. If it was created before reinstalling the system or on another computer, take ownership of it in the folder properties first.',
      [ErrorCode.dataLocationUnsupported]: 'The file system on this drive cannot hold MonkeyAI data (it does not support symbolic links).',
      [ErrorCode.dataLocationNetwork]: 'Network locations are not supported. Choose a folder on a local drive.',
      [ErrorCode.dataLocationBusy]: 'The data in this folder was partly deleted earlier and can no longer be used.',
    } as Record<string, string>,
    deletingDetail: 'Choose the data folder again, or use the default location.',
    deletingDefaultDetail: 'MonkeyAI has to move this incomplete data aside and delete it before it can start from the default location with fresh data, but it cannot be moved right now (a program may be using files in it, or the system drive may be full). Fix this and try again, or choose the data folder again.',
    invalid: 'The data location record cannot be read, so MonkeyAI cannot tell where your data is.',
    recoveryDetail: 'If the data is on an external or another drive, connect it and try again. You can also choose the data folder again or use the default location.',
    retry: 'Try Again',
    choose: 'Choose Folder…',
    useDefault: 'Use Default Location',
    quit: 'Quit',
    notData: 'The selected folder does not contain MonkeyAI data.',
    notDataDetail: 'Choose the folder where MonkeyAI data was stored.',
    useDefaultMessage: 'Use the default location?',
    useDefaultDetail: (dir: string) => `MonkeyAI will start from the default location: ${dir}\n\nData in the original folder will not appear. When it is available again, you can switch back in Settings → Storage.`,
    back: 'Back',
  },
}

/** 迁移、恢复模式的 userData 是临时目录，偏好还在数据目录里：直接读那份 prefs.json 的 locale */
function localeFrom(dir: string | null): Locale {
  let preferred: unknown
  if (dir) {
    try {
      preferred = (JSON.parse(readFileSync(join(dir, 'prefs.json'), 'utf8')) as { locale?: unknown }).locale
    } catch {
      // 没有偏好时按系统语言
    }
  }
  return resolveLocale(preferred, app.getLocale())
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** 进度页是一段内联 HTML：不需要 preload，主进程用 executeJavaScript 推进度，取消按钮触发窗口的 close */
function progressPage(text: (typeof TEXT)[Locale], heading: string, from: string, to: string): string {
  const dark = nativeTheme.shouldUseDarkColors
  const [background, foreground, muted, track, accent] = dark ? ['#171717', '#fafafa', '#a3a3a3', '#262626', '#fafafa'] : ['#ffffff', '#0a0a0a', '#737373', '#e5e5e5', '#171717']
  return `<!doctype html><html><head><meta charset="utf-8">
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
  <div id="status">${escapeHtml(text.preparing)}</div>
  <div class="track"><div class="bar" id="bar"></div></div>
  <div class="muted" id="detail">&nbsp;</div>
  <div class="paths muted"><span>${escapeHtml(text.from)}</span><span title="${escapeHtml(from)}">${escapeHtml(from)}</span><span>${escapeHtml(text.to)}</span><span title="${escapeHtml(to)}">${escapeHtml(to)}</span></div>
  <footer><span class="muted">${escapeHtml(text.hint)}</span><button id="cancel">${escapeHtml(text.cancel)}</button></footer>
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

function describe(error: unknown): string {
  const parts: string[] = []
  for (let current: unknown = error; current && parts.length < 4; current = (current as { cause?: unknown }).cause) {
    parts.push(current instanceof Error ? current.message : String(current))
  }
  return parts.join(' <- ')
}

/** 迁移模式：复制或直接使用目标数据，写回位置记录后重启；无论成败都不在这里拉起业务 */
export function runMigration(startup: MigrateStartup, paths: SpecialStartupPaths): void {
  if (!app.requestSingleInstanceLock()) {
    // 多半是另一个迁移窗口已经开着；拿不到锁的原因记下来，文件系统不支持锁时也查得到
    writeLog('warn', 'main', `[data-location] migration mode could not get the single-instance lock under ${startup.userData}; quitting`)
    app.quit()
    return
  }
  let window: BrowserWindow | null = null
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  void app.whenReady().then(async () => {
    const { pending } = startup
    const text = TEXT[localeFrom(pending.from)]
    // 直接使用已有数据、重新开始都不复制，只是切换位置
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
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(progressPage(text, heading, pending.from, pending.to))}`)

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
        detail: text.progress(progress.files, progress.totalFiles, progress.phase === 'verify' ? progress.totalBytes : progress.bytes, progress.totalBytes),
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
    const code = outcome.error === undefined ? null : (errorCode(outcome.error) ?? ErrorCode.dataLocationCopyFailed)
    const summary = code ? `migration failed (${code}): ${pending.from} -> ${pending.to}: ${describe(outcome.error)}` : `migration finished: ${pending.mode} ${pending.from} -> ${pending.to}${outcome.report ? ` (${outcome.report.files} files, ${outcome.report.bytes} bytes, ${outcome.report.skippedLinks.length} links skipped)` : ''}`
    writeLog(code ? 'error' : 'info', 'main', `[data-location] ${summary}`)
    if (outcome.recordError !== undefined) {
      // 位置记录写不进去：pending 还在，重启只会再进一次迁移。说明原因后退出，腾出空间再打开时迁移会重新开始
      writeLog('error', 'main', `[data-location] could not update the location record: ${describe(outcome.recordError)}`)
      recordOutcome(pending.from, [summary, `could not update the location record: ${describe(outcome.recordError)}`])
      if (!win.isDestroyed()) await dialog.showMessageBox(win, { type: 'error', message: text.failedMessage, detail: text.recordFailed(paths.locationFile), buttons: [text.ok], noLink: true })
      finished = true
      app.exit(1)
      return
    }
    // 回滚没删干净：半截副本带着未完成标识留着，不会被当成数据，下次正常启动接着删
    const rollback = outcome.rollbackError === undefined ? [] : [`rollback incomplete, will retry on next start: ${describe(outcome.rollbackError)}`]
    if (rollback.length) writeLog('warn', 'main', `[data-location] ${rollback[0]}`)
    recordOutcome(code ? pending.from : pending.to, [summary, ...rollback, ...(outcome.report?.skippedLinks.map((link) => `skipped link: ${link}`) ?? [])])
    if (code && code !== ErrorCode.dataLocationCancelled && !win.isDestroyed()) {
      await dialog.showMessageBox(win, { type: 'error', message: text.failedMessage, detail: text.failedDetail(text.reasons[code] ?? text.reasons[ErrorCode.dataLocationCopyFailed]), buttons: [text.ok], noLink: true })
    }
    finished = true
    relaunchApp()
    app.exit(0)
  }).catch((error) => {
    // 窗口都没建起来之类的意外：不带着半截状态停在后台，原数据没动，下次启动会重新进入迁移
    writeLog('error', 'main', `[data-location] migration window failed: ${describe(error)}`)
    dialog.showErrorBox('MonkeyAI', describe(error))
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
  void app.whenReady().then(async () => {
    const text = TEXT[localeFrom(startup.dataDir && looksLikeData(startup.dataDir) ? startup.dataDir : defaultDir)]
    const restart = () => {
      relaunchApp()
      app.exit(0)
    }
    // 待删的旧数据登记着“迁到哪里之后才删”：换到别处后它们不会被执行，旧数据保留
    const save = (next: LocationRecord) => {
      if (startup.reason === 'invalid') backupLocationRecord(paths.locationFile)
      writeLocationRecord(paths.locationFile, next)
    }
    const base: LocationRecord = startup.record ?? { version: 1 }
    const dir = startup.dataDir ?? ''
    // 删到一半的正是默认位置时，“使用默认位置”就是再挪一次，和重试一样，不再单独列出
    const defaultBroken = startup.reason === 'deleting' && samePath(dir, defaultDir)
    const message = { invalid: text.invalid, missing: text.missing(dir), mismatch: text.mismatch(dir), deleting: text.deleting(dir) }[startup.reason]
    const detail = startup.reason !== 'deleting' ? text.recoveryDetail : defaultBroken ? text.deletingDefaultDetail : text.deletingDetail
    const actions = defaultBroken ? (['retry', 'choose', 'quit'] as const) : (['retry', 'choose', 'useDefault', 'quit'] as const)
    const unavailable = `data location unavailable (${startup.reason}): ${startup.dataDir ?? '-'}`
    writeLog('warn', 'main', `[data-location] ${unavailable}`)
    // 恢复界面的日志在它自己的临时目录里，下次正常启动就删了：用户的决定另记到接下来要用的数据目录
    const note = (target: string, decision: string) => recordOutcome(target, [`${unavailable}; ${decision}`])
    for (;;) {
      const { response } = await dialog.showMessageBox({ type: 'warning', title: text.unavailableTitle, message, detail, buttons: actions.map((action) => text[action]), defaultId: 0, cancelId: actions.length - 1, noLink: true })
      const action = actions[response] ?? 'quit'
      if (action === 'retry') {
        const next = resolveStartup({ defaultDir, file: paths.locationFile, recoveryDir: paths.recoveryDir })
        if (next.kind === 'recover') continue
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
        const confirm = await dialog.showMessageBox({ type: 'warning', message: text.useDefaultMessage, detail: text.useDefaultDetail(defaultDir), buttons: [text.back, text.useDefault], defaultId: 0, cancelId: 0, noLink: true })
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
    writeLog('error', 'main', `[data-location] recovery failed: ${describe(error)}`)
    dialog.showErrorBox('MonkeyAI', describe(error))
    app.exit(1)
  })
}
