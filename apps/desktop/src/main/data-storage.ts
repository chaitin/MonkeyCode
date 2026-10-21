/**
 * [INPUT]: 依赖 Electron 应用路径与对话框、位置记录与迁移文件操作、账号数据密钥检查、更新器的退出安装开关与安装状态、重启入口、可信 IPC 与日志。
 * [OUTPUT]: 导出 setupDataStorage：注册数据存储位置 IPC（只在 Windows 上接受更改，更新正在安装时拒绝）；正常启动后补写数据目录标识、收掉迁移残留、删除迁移前的旧数据。
 * 导出 migrationScheduled，供更新器在迁移排定后拒绝安装。
 * [POS]: 正常模式下的数据存储位置宿主（docs/DATA-LOCATION-PLAN.md）；迁移与位置不可用两种启动模式在 data-migration.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app, dialog } from 'electron'
import type { DataLocationPlan, DataLocationStatus, DataLocationUsage } from '@monkeyai/host-bridge'
import { CodedError, ErrorCode } from '@monkeyai/protocol'
import { dataKeysReadable } from './accounts'
import {
  checkTarget,
  chooseTarget,
  freeSpace,
  INCOMPLETE_FILE,
  insidePath,
  measureDataDir,
  MIGRATION_DIR,
  readLocationRecord,
  readMarker,
  requiredSpace,
  reservedLocations,
  samePath,
  writeLocationRecord,
  writeMarker,
  type CleanupTask,
  type DataUsage,
  type LocationRecord,
  type MigrationMode,
  type TargetChoice,
  type TargetContext,
} from './data-location'
import { relaunchApp } from './data-migration'
import { clearPartialCopy, removeOldData, removeTree } from './data-transfer'
import { flag, handle, none, text, trustedWindow } from './ipc'
import { writeLog } from './logging'
import { skipInstallOnQuit } from './updater'

export interface DataStorageOptions {
  /** 这次启动的来源：MONKEYAI_USER_DATA 指定时不能在设置里更改 */
  source: 'default' | 'custom' | 'env'
  defaultDir: string
  /** 位置记录文件（不在任何数据目录里） */
  locationFile: string
  /** 位置不可用时恢复界面用过的 userData，正常启动后删掉 */
  recoveryDir: string
  /** 启动后多久开始删除旧数据；测试里缩短 */
  cleanupDelayMs?: number
  /** 只有 Windows 能在设置里更改位置；默认取当前平台，测试里指定 */
  platform?: NodeJS.Platform
  /** 更新是否正在安装（即将退出并启动安装器）：这时排定迁移，重启后的迁移窗口会被安装器结束 */
  updateInstalling?: () => boolean
}

// 选择与确认之间不能太久：目标目录、剩余空间都可能变
const PLAN_TTL_MS = 10 * 60 * 1000
// 统计整个数据目录可能要几秒，短时间内重复打开设置页时复用
const USAGE_TTL_MS = 30 * 1000
// 启动后等一会儿再删旧数据，不和窗口、运行时的启动抢磁盘
const CLEANUP_DELAY_MS = 15 * 1000

const execFileAsync = promisify(execFile)

let options: DataStorageOptions = { source: 'default', defaultDir: '', locationFile: '', recoveryDir: '' }
const plans = new Map<string, { choice: TargetChoice; bytes: number; expires: number }>()
let usage: { promise: Promise<DataUsage>; at: number } | null = null
let cleanupRunning = false
let cleanupTimer: ReturnType<typeof setTimeout> | null = null
// 已经确认迁移、正在退出：不再开始删除，也不再改写位置记录里的待删项
let applying = false

const currentDir = () => app.getPath('userData')

/** 迁移已排定、正在退出重启：更新器据此拒绝安装，免得安装器结束重启后的迁移窗口 */
export function migrationScheduled(): boolean {
  return applying
}
const log = (level: 'info' | 'warn' | 'error', message: string) => writeLog(level, 'main', `[data-location] ${message}`)

/**
 * 读位置记录。读不出来或读不懂时抛出，调用方不能拿“没有记录”当默认值再写回去：
 * 那样会抹掉 dataDir，下次启动落到默认位置的一份空数据上。
 */
function storedRecord(): LocationRecord | null {
  const { record, invalid } = readLocationRecord(options.locationFile)
  if (invalid) throw new CodedError(ErrorCode.dataLocationRecord)
  return record
}

function describe(error: unknown): string {
  const parts: string[] = []
  for (let current: unknown = error; current && parts.length < 4; current = (current as { cause?: unknown }).cause) {
    parts.push(current instanceof Error ? current.message : String(current))
  }
  return parts.join(' <- ')
}

function targetContext(): TargetContext {
  const reserved = reservedLocations({ exe: app.getPath('exe'), temp: app.getPath('temp'), platform: process.platform, locationFile: options.locationFile, recoveryDir: options.recoveryDir })
  return { currentDir: currentDir(), defaultDir: options.defaultDir, folderName: app.getName(), reserved }
}

/** 当前数据目录就是 path 或在它里面：启动后的各种收拾都不能删它（恢复界面可能把数据指到了意想不到的地方） */
function holdsCurrentData(path: string): boolean {
  const current = currentDir()
  return samePath(path, current) || insidePath(path, current)
}

function requireChangeable(): void {
  if (options.source === 'env') throw new CodedError(ErrorCode.dataLocationLocked)
  // 设置里的更改入口只在 Windows 上提供（docs/DATA-LOCATION-PLAN.md 第 13 节）；启动解析、迁移与恢复本身各平台通用，已有的位置记录照常生效
  if ((options.platform ?? process.platform) !== 'win32') throw new CodedError(ErrorCode.invalidRequest)
  // 安装器即将启动：它会结束安装目录里的所有进程，包括重启后的迁移窗口（docs/WINDOWS-UPDATE-HARDENING-PLAN.md 4.7）
  if (options.updateInstalling?.()) throw new CodedError(ErrorCode.updateInProgress)
}

function measure(): Promise<DataUsage> {
  if (!usage || Date.now() - usage.at > USAGE_TTL_MS) {
    const promise = measureDataDir(currentDir())
    usage = { promise, at: Date.now() }
    promise.catch(() => { usage = null })
  }
  return usage.promise
}

function status(): DataLocationStatus {
  // 记录暂时读不出来时只是不显示迁移状态；不影响当前位置的展示
  const stored = readLocationRecord(options.locationFile).record
  const task = stored?.cleanup?.[0]
  return {
    dir: currentDir(),
    defaultDir: options.defaultDir,
    source: options.source,
    cleanup: task ? { dir: task.dir, state: cleanupRunning ? 'running' : task.error ? 'failed' : 'pending', ...(task.error ? { error: task.error } : {}) } : null,
    lastResult: stored?.lastResult ?? null,
  }
}

async function plan(choice: TargetChoice): Promise<DataLocationPlan> {
  const bytes = choice.mode === 'copy' ? (await measure()).copyBytes : 0
  const free = freeSpace(choice.target)
  // 连一份新数据都放不下时哪种方式都用不了；只是放不下现有数据时，仍可以不迁移、在新位置重新开始
  if (choice.mode === 'copy' && free !== null && free < requiredSpace(0)) throw new CodedError(ErrorCode.dataLocationNoSpace)
  plans.clear()
  const token = randomUUID()
  plans.set(token, { choice, bytes, expires: Date.now() + PLAN_TTL_MS })
  return { token, target: choice.target, mode: choice.mode, bytes, freeBytes: free, copyFits: choice.mode !== 'copy' || free === null || free >= requiredSpace(bytes) }
}

/**
 * Windows 上非系统盘根目录的默认权限通常允许本机其他账户读写新建的文件夹，0o700 在那里不起作用：
 * 新建的数据目录去掉继承，只留当前用户、SYSTEM 与 Administrators。失败只记日志，不阻止迁移。
 */
async function restrictToCurrentUser(dir: string): Promise<void> {
  if (process.platform !== 'win32') return
  try {
    const { stdout } = await execFileAsync('whoami', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true })
    const sid = stdout.trim().split(',').pop()?.replace(/"/g, '').trim()
    if (!sid || !/^S-1-[0-9-]+$/.test(sid)) throw new Error(`unexpected whoami output: ${stdout.trim()}`)
    await execFileAsync('icacls', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true })
  } catch (error) {
    log('warn', `could not restrict access to ${dir}: ${describe(error)}`)
  }
}

/**
 * 确认更改位置：记下待执行的迁移并重启。startFresh 表示不迁移现有数据、在新位置从一份新数据开始，只对空目标（copy 计划）有效；
 * 这时不登记删除原位置的数据：原位置是那份数据唯一的去处，以后在设置里选回它就能切回去。
 */
async function apply(token: string, deleteSource: boolean, startFresh: boolean): Promise<void> {
  requireChangeable()
  const entry = plans.get(token)
  if (!entry || entry.expires < Date.now()) throw new CodedError(ErrorCode.dataLocationExpired)
  plans.clear()
  const { choice } = entry
  if (startFresh && choice.mode !== 'copy') throw new CodedError(ErrorCode.invalidRequest)
  const mode: MigrationMode = startFresh ? 'fresh' : choice.mode
  const stored = storedRecord()
  checkTarget(choice, targetContext())
  // 后台正删着这个旧位置：现在重启会打断删除，切过去的就是一份删了一半的数据
  if (cleanupRunning && (stored?.cleanup ?? []).some((task) => samePath(task.dir, choice.target))) throw new CodedError(ErrorCode.dataLocationBusy)
  if (mode !== 'adopt') {
    const free = freeSpace(choice.target)
    if (free !== null && free < requiredSpace(mode === 'copy' ? entry.bytes : 0)) throw new CodedError(ErrorCode.dataLocationNoSpace)
  }
  // 退出要等运行时收尾（十几秒）：这期间不再开始删除旧数据，免得删到马上要切过去的目录。
  // 置位必须早于下面那些会跑外部命令的步骤——Windows 上 restrictToCurrentUser 要调 icacls，耗时几百毫秒，
  // 而启动时排定的清理定时器可能就在这段窗口里触发，把旧数据删掉。
  applying = true
  if (cleanupTimer) clearTimeout(cleanupTimer)
  let createdTarget = false
  try {
    if (mode !== 'adopt' && !existsSync(choice.target)) {
      mkdirSync(choice.target, { recursive: true, mode: 0o700 })
      createdTarget = true
      await restrictToCurrentUser(choice.target)
    }
    // 设置权限要跑外部命令：这段时间里更新可能已经开始安装。再查一次，查完立即置位，中间没有让出执行，
    // 更新器之后读到的就是已排定的迁移
    if (options.updateInstalling?.()) {
      if (createdTarget) await rmdir(choice.target).catch(() => {})
      throw new CodedError(ErrorCode.updateInProgress)
    }
  } catch (error) {
    // 没排定迁移：恢复清理的排期，别让旧数据一直留着
    applying = false
    if (stored?.cleanup?.length) cleanupTimer = setTimeout(() => { void runCleanup() }, options.cleanupDelayMs ?? CLEANUP_DELAY_MS)
    throw error
  }
  try {
    writeLocationRecord(options.locationFile, {
      ...(stored ?? { version: 1 }),
      pending: { id: randomUUID(), from: currentDir(), to: choice.target, mode, createdTarget, deleteSource: mode === 'copy' && deleteSource, createdAt: new Date().toISOString(), pid: process.pid },
    })
  } catch (error) {
    // 记录写不进去（系统盘满）：不迁移，刚建的空目标也收掉
    applying = false
    if (createdTarget) await rmdir(choice.target).catch(() => {})
    if (stored?.cleanup?.length) cleanupTimer = setTimeout(() => { void runCleanup() }, options.cleanupDelayMs ?? CLEANUP_DELAY_MS)
    log('error', `could not write the location record: ${describe(error)}`)
    throw new CodedError(ErrorCode.dataLocationRecord, error)
  }
  log('info', `migration scheduled: ${mode} ${currentDir()} -> ${choice.target}`)
  skipInstallOnQuit()
  // 先让 IPC 回包，再走正常退出：before-quit 会等运行时退干净，重启后进入迁移窗口
  setImmediate(() => {
    relaunchApp()
    app.quit()
  })
}

const taskKey = (task: CleanupTask) => `${task.dir}\u0000${task.for}`

/**
 * 新位置正常启动后删除迁移前的旧数据。只删“迁到当前位置时登记的”那些：从恢复界面换到别处、或又搬回旧位置时，
 * 这些登记就不再适用，去掉而不是删（宁可留着旧数据）。删之前先确认数据密钥能解开，确认不了就留到下次启动。
 */
async function runCleanup(): Promise<void> {
  if (cleanupRunning || applying) return
  cleanupRunning = true
  try {
    const stored = storedRecord()
    const tasks = stored?.cleanup ?? []
    if (!stored || !tasks.length) return
    const current = currentDir()
    const runnable = tasks.filter((task) => samePath(task.for, current) && !samePath(task.dir, current) && !insidePath(task.dir, current) && !insidePath(current, task.dir))
    if (runnable.length !== tasks.length) {
      const { cleanup: _cleanup, ...rest } = stored
      writeLocationRecord(options.locationFile, runnable.length ? { ...rest, cleanup: runnable } : rest)
      log('info', `dropped cleanup that no longer applies here: ${tasks.filter((task) => !runnable.includes(task)).map((task) => task.dir).join(', ')}`)
    }
    if (!runnable.length) return
    if (!dataKeysReadable()) {
      log('warn', 'data keys are not readable at the new location; keeping the old data')
      const latest = storedRecord()
      if (latest?.cleanup) writeLocationRecord(options.locationFile, { ...latest, cleanup: latest.cleanup.map((task) => (runnable.some((item) => taskKey(item) === taskKey(task)) ? { ...task, error: ErrorCode.credentialsLocked } : task)) })
      return
    }
    const done = new Set<string>()
    const failed = new Map<string, string>()
    for (const task of runnable) {
      if (applying) break
      try {
        await removeOldData(task, { currentDir: current })
        done.add(taskKey(task))
        log('info', `removed old data at ${task.dir}`)
      } catch (error) {
        failed.set(taskKey(task), describe(error))
        log('error', `could not remove old data at ${task.dir}: ${describe(error)}`)
      }
    }
    // 删除可能持续好几分钟，期间记录可能被改过（比如用户又确认了一次迁移）：在最新的记录上合并结果
    const latest = storedRecord()
    if (!latest) return
    const { cleanup: latestTasks = [], ...rest } = latest
    const remaining = latestTasks.filter((task) => !done.has(taskKey(task))).map((task) => (failed.has(taskKey(task)) ? { ...task, error: failed.get(taskKey(task)) } : task))
    writeLocationRecord(options.locationFile, remaining.length ? { ...rest, cleanup: remaining } : rest)
  } catch (error) {
    log('error', `old data cleanup stopped: ${describe(error)}`)
  } finally {
    cleanupRunning = false
  }
}

/**
 * 上次迁移失败时，目标里只剩迁移窗口的临时目录（当时还在用，删不掉）：删一次，目录是那次建的且因此变空就一并收掉。
 * 删掉的从记录里去掉；删不掉（被占用）的留着下次启动再试。
 */
async function tidyDiscard(): Promise<void> {
  const tasks = storedRecord()?.discard ?? []
  if (!tasks.length) return
  const done = new Set<string>()
  for (const task of tasks) {
    // 已经是当前数据目录，或者当前数据就在它里面：里面的东西一个都不动，登记直接去掉
    if (holdsCurrentData(task.dir)) {
      done.add(task.dir)
      continue
    }
    try {
      // 回滚没删干净的半截副本：只删暂存目录和未完成标识里记下的条目，用户另放进去的文件不动，标识最后删
      if (existsSync(join(task.dir, INCOMPLETE_FILE))) await clearPartialCopy(task.dir)
      await removeTree(join(task.dir, MIGRATION_DIR))
      if (task.created && !samePath(task.dir, options.defaultDir)) await rmdir(task.dir).catch(() => {})
      done.add(task.dir)
    } catch (error) {
      log('warn', `could not remove failed migration leftovers at ${task.dir}: ${describe(error)}`)
    }
  }
  const latest = storedRecord()
  if (!latest?.discard) return
  const { discard, ...rest } = latest
  const remaining = discard.filter((task) => !done.has(task.dir))
  writeLocationRecord(options.locationFile, remaining.length ? { ...rest, discard: remaining } : rest)
}

export function setupDataStorage(next: DataStorageOptions): void {
  options = next
  const dir = currentDir()
  if (next.source !== 'env') {
    let stored: LocationRecord | null = null
    try {
      stored = storedRecord()
    } catch (error) {
      log('warn', `location record unreadable: ${describe(error)}`)
    }
    // 迁移已经切到这里、只差删掉未完成标识时中断（标识删不掉、或刚好断电）：只有确认那次迁移已经提交——
    // 数据目录标识（复制、核对、挪到位都做完才写）在，并且和位置记录对得上——才删这个标识；没复制完的副本不能就这样变成有效数据
    const incomplete = existsSync(join(dir, INCOMPLETE_FILE))
    const marker = readMarker(dir)
    if (incomplete && marker && (stored?.dataId === undefined || marker.dataId === stored.dataId)) {
      try {
        rmSync(join(dir, INCOMPLETE_FILE), { force: true })
      } catch (error) {
        log('warn', `could not remove the stale incomplete mark: ${describe(error)}`)
      }
    }
    // 默认位置的老数据没有标识：补上，之后迁移和“直接使用已有数据”都认得出来。没复制完的副本不补，免得它被认成完整数据。
    // 自定义位置在启动时已经核对过标识，这里读不到只会是暂时的，补写一个新标识反而会让下次启动认不出来
    if (next.source === 'default' && !marker && !incomplete) {
      try {
        writeMarker(dir, stored?.dataId)
      } catch (error) {
        log('warn', `could not write data marker: ${describe(error)}`)
      }
    }
    void removeTree(join(dir, MIGRATION_DIR)).catch((error) => log('warn', `could not remove migration leftovers: ${describe(error)}`))
    // 恢复用的临时目录正常启动后就没用了；当前数据在它里面时（从恢复界面指到了这里）不能删
    if (holdsCurrentData(next.recoveryDir)) log('warn', `the data folder is inside the recovery folder; keeping ${next.recoveryDir}`)
    else void removeTree(next.recoveryDir).catch(() => {})
    void tidyDiscard().catch((error) => log('warn', `could not tidy failed migration targets: ${describe(error)}`))
    if (stored?.cleanup?.length) cleanupTimer = setTimeout(() => { void runCleanup() }, next.cleanupDelayMs ?? CLEANUP_DELAY_MS)
  }

  handle('data-location:get', none, () => status())
  handle('data-location:usage', none, async (): Promise<DataLocationUsage> => {
    const value = await measure()
    return { bytes: value.bytes, files: value.files }
  })
  handle('data-location:pick', none, async (event) => {
    requireChangeable()
    const result = await dialog.showOpenDialog(trustedWindow(event), { properties: ['openDirectory', 'createDirectory'] })
    const picked = result.canceled ? undefined : result.filePaths[0]
    if (!picked) return null
    return plan(chooseTarget(picked, targetContext()))
  })
  handle('data-location:apply', (args: unknown[]): [string, boolean, boolean] => [text(args[0], ErrorCode.invalidRequest, 64), flag(args[1], ErrorCode.invalidRequest), flag(args[2], ErrorCode.invalidRequest)], (_event, token, deleteSource, startFresh) => apply(token, deleteSource, startFresh))
}
