/**
 * [INPUT]: 依赖 Node 文件系统与进程信号、data-location 的跳过规则、标识、数据目录判定、目标内容归属与路径比较。
 * [OUTPUT]: 导出数据目录的复制与核对、逐项删除、半截副本按记下的范围清理、迁移执行（经暂存目录复制再挪到位）与位置记录写回，以及旧数据删除。迁移失败按实际操作生成供窗口和位置记录共用的错误码。
 * [POS]: 数据迁移的文件操作边界；不依赖 Electron，进度回调与取消信号由调用方传入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { constants, existsSync, writeFileSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, readlink, rename, rm, rmdir, stat, symlink, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { CodedError, ErrorCode, errorCode } from '@monkeyai/protocol'
import {
  DELETING_FILE,
  foreignEntries,
  INCOMPLETE_FILE,
  insidePath,
  isBeingDeleted,
  isLeftover,
  looksLikeData,
  MARKER_FILE,
  MIGRATION_DIR,
  readIncomplete,
  readMarker,
  samePath,
  skippedInTransfer,
  stagingDir,
  writeIncomplete,
  writeLocationRecord,
  writeMarker,
  type CleanupTask,
  type LocationRecord,
  type PendingMigration,
} from './data-location.ts'

export interface TransferProgress {
  /** wait：等发起迁移的实例退干净；copy：复制；verify：核对 */
  phase: 'wait' | 'copy' | 'verify'
  files: number
  totalFiles: number
  bytes: number
  totalBytes: number
}

export interface TransferReport {
  files: number
  bytes: number
  /** 没能按原样重建的链接（相对路径）；Windows 上没有创建符号链接的权限时出现 */
  skippedLinks: string[]
}

export interface TransferOptions {
  signal?: AbortSignal
  onProgress?: (progress: TransferProgress) => void
  platform?: NodeJS.Platform
  /** 文件被占用时的退避基数；测试里缩短 */
  retryDelayMs?: number
  /** 等发起迁移的实例退出的上限；测试里缩短 */
  waitTimeoutMs?: number
  /** 进程是否还在；测试里替换 */
  isAlive?: (pid: number) => boolean
  /** 复制完最终所在的目录：先复制到暂存目录时，指向源目录内部的绝对链接按它改写；默认就是复制的目标 */
  linkRoot?: string
}

interface Entry {
  parts: string[]
  kind: 'dir' | 'file' | 'link'
  size: number
  mode: number
}

const posix = process.platform !== 'win32'

// 杀毒软件和索引服务会短暂占住刚写的文件，上一个实例的子进程退出时也可能还握着文件（Windows 上表现为 EBUSY / EPERM / EACCES）。
// 按指数退避重试，基数 200ms 时总共约等 5 秒
const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE'])
const RETRY_ATTEMPTS = 6
const RETRY_CAP_MS = 2000
// 刚复制完的整棵目录可能还在被杀毒软件逐个扫描，Windows 上这时改名会被拒：挪到位多等一会儿（基数 200ms 时约 20 秒）
const MOVE_ATTEMPTS = 12

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code

async function retry<T>(operation: () => Promise<T>, delayMs: number, attempts = RETRY_ATTEMPTS): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      const code = codeOf(error)
      if (attempt >= attempts || !code || !TRANSIENT.has(code)) throw error
      await new Promise((done) => setTimeout(done, Math.min(delayMs * 2 ** (attempt - 1), RETRY_CAP_MS)))
    }
  }
}

function checkAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CodedError(ErrorCode.dataLocationCancelled)
}

/** 进程是否还在：EPERM 说明进程在、只是不归我们管 */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return codeOf(error) === 'EPERM'
  }
}

// 发起迁移的实例退出时最多等十几秒收尾；迁移比发起晚这么久，说明它早就退了
const STALE_REQUEST_MS = 5 * 60 * 1000

/**
 * 重启没成功、用户过了很久才再打开时，发起迁移的实例早已退出，它的进程号却可能已被别的程序复用：
 * 再按进程号等只会白等一分钟，然后以“上一个 MonkeyAI 没有退出”失败。时间读不懂（或系统时间被往回调）时照常等
 */
function requestedLongAgo(pending: PendingMigration): boolean {
  return Date.now() - Date.parse(pending.createdAt) > STALE_REQUEST_MS
}

/**
 * 发起迁移的实例退出时还要等运行时收尾（最多十几秒）。用户在这期间手动再打开应用，新进程会抢先进入迁移，
 * 而源目录还在被写；所以先等它退干净再读源目录，超时就放弃这次迁移。
 */
async function waitForExit(pid: number, options: TransferOptions): Promise<void> {
  const { signal, onProgress = () => {}, waitTimeoutMs = 60_000, isAlive = processAlive } = options
  const deadline = Date.now() + waitTimeoutMs
  while (isAlive(pid)) {
    checkAborted(signal)
    if (Date.now() >= deadline) throw new CodedError(ErrorCode.dataLocationInUse)
    onProgress({ phase: 'wait', files: 0, totalFiles: 0, bytes: 0, totalBytes: 0 })
    await new Promise((done) => setTimeout(done, 200))
  }
}

/** 先序遍历：目录条目排在它的子项前面，复制时按顺序建目录即可 */
async function scan(root: string, signal: AbortSignal | undefined, delayMs: number): Promise<Entry[]> {
  const entries: Entry[] = []
  const walk = async (dir: string, parts: string[]): Promise<void> => {
    checkAborted(signal)
    const names = await retry(() => readdir(dir), delayMs)
    for (const name of names) {
      const childParts = [...parts, name]
      if (skippedInTransfer(childParts)) continue
      const path = join(dir, name)
      const info = await retry(() => lstat(path), delayMs)
      if (info.isSymbolicLink()) entries.push({ parts: childParts, kind: 'link', size: 0, mode: info.mode })
      else if (info.isDirectory()) {
        entries.push({ parts: childParts, kind: 'dir', size: 0, mode: info.mode })
        await walk(path, childParts)
      } else if (info.isFile()) entries.push({ parts: childParts, kind: 'file', size: info.size, mode: info.mode })
      // 套接字、管道这类特殊文件不是数据，不复制
    }
  }
  await walk(root, [])
  return entries
}

/** path 在 root 里面：只按字面比较，用来判断链接是不是指向被复制的这棵树 */
function insideTree(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * 链接按链接本身重建，不跟进去复制。指向源目录内部的绝对链接（Windows 上 pnpm 的 junction）改指新位置（linkRoot，
 * 先复制到暂存目录时是挪到位以后的位置），否则旧数据删掉后链接就断了。Windows 没有符号链接权限时，目录链接退回 junction，文件链接放弃。
 */
async function copyLink(from: string, to: string, sourceRoot: string, linkRoot: string, platform: NodeJS.Platform): Promise<boolean> {
  const raw = await readlink(from)
  const linkTarget = isAbsolute(raw) && insideTree(sourceRoot, raw) ? join(linkRoot, relative(resolve(sourceRoot), resolve(raw))) : raw
  let directory = false
  try {
    directory = (await stat(from)).isDirectory()
  } catch {
    // 断开的链接按文件链接重建
  }
  try {
    await symlink(linkTarget, to, directory ? 'dir' : 'file')
    return true
  } catch {
    if (platform !== 'win32' || !directory) return false
    try {
      await symlink(isAbsolute(linkTarget) ? linkTarget : resolve(dirname(to), linkTarget), to, 'junction')
      return true
    } catch {
      return false
    }
  }
}

/** 复制完逐项核对类型与大小；任何不一致都算失败，由调用方回滚 */
async function verify(target: string, entries: Entry[], skipped: Set<string>, signal: AbortSignal | undefined, onProgress: (files: number) => void): Promise<void> {
  let checked = 0
  for (const entry of entries) {
    checkAborted(signal)
    const rel = entry.parts.join('/')
    if (skipped.has(rel)) continue
    let info
    try {
      info = await lstat(join(target, ...entry.parts))
    } catch (error) {
      throw new CodedError(ErrorCode.dataLocationVerifyFailed, new Error(`missing ${rel}`, { cause: error }))
    }
    const matches = entry.kind === 'link' ? info.isSymbolicLink() : entry.kind === 'dir' ? info.isDirectory() : info.isFile() && info.size === entry.size
    if (!matches) throw new CodedError(ErrorCode.dataLocationVerifyFailed, new Error(`mismatch ${rel}`))
    if (entry.kind === 'file') onProgress(++checked)
  }
}

/** 把 source 复制到已存在的空目录 target；中途失败或取消时抛出，已复制的内容由调用方清掉 */
export async function copyDataDir(source: string, target: string, options: TransferOptions = {}): Promise<TransferReport> {
  const { signal, onProgress = () => {}, platform = process.platform, retryDelayMs = 200, linkRoot = target } = options
  let entries: Entry[]
  try {
    entries = await scan(source, signal, retryDelayMs)
  } catch (error) {
    if (error instanceof CodedError) throw error
    throw new CodedError(ErrorCode.dataLocationCopyFailed, error)
  }
  const totalFiles = entries.filter((entry) => entry.kind === 'file').length
  const totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  const report: TransferReport = { files: 0, bytes: 0, skippedLinks: [] }
  // 只读目录（Go 模块缓存之类）先按属主可写建出来，内容放进去之后再改回原权限
  const restoreModes: { path: string; mode: number }[] = []
  onProgress({ phase: 'copy', files: 0, totalFiles, bytes: 0, totalBytes })
  for (const entry of entries) {
    checkAborted(signal)
    const from = join(source, ...entry.parts)
    const to = join(target, ...entry.parts)
    try {
      if (entry.kind === 'dir') {
        const mode = entry.mode & 0o777
        await retry(() => mkdir(to, { recursive: true, mode: mode | 0o700 }), retryDelayMs)
        if (posix && (mode & 0o700) !== 0o700) restoreModes.push({ path: to, mode })
      } else if (entry.kind === 'file') {
        await retry(() => copyFile(from, to, constants.COPYFILE_EXCL), retryDelayMs)
        report.files += 1
        report.bytes += entry.size
        onProgress({ phase: 'copy', files: report.files, totalFiles, bytes: report.bytes, totalBytes })
      } else if (!(await copyLink(from, to, source, linkRoot, platform))) {
        report.skippedLinks.push(entry.parts.join('/'))
      }
    } catch (error) {
      throw new CodedError(ErrorCode.dataLocationCopyFailed, new Error(`copy ${entry.parts.join('/')}`, { cause: error }))
    }
  }
  try {
    for (const { path, mode } of restoreModes.reverse()) await chmod(path, mode)
  } catch (error) {
    throw new CodedError(ErrorCode.dataLocationCopyFailed, new Error('restore directory modes', { cause: error }))
  }
  onProgress({ phase: 'verify', files: 0, totalFiles, bytes: totalBytes, totalBytes })
  await verify(target, entries, new Set(report.skippedLinks), signal, (files) => onProgress({ phase: 'verify', files, totalFiles, bytes: totalBytes, totalBytes }))
  return report
}

async function removeFile(path: string, delayMs: number): Promise<void> {
  const remove = async () => {
    try {
      await unlink(path)
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error
    }
  }
  try {
    await remove()
  } catch (error) {
    // Windows 上只读文件（.git 的对象之类）删不掉：去掉只读属性再删
    if (!posix && (codeOf(error) === 'EPERM' || codeOf(error) === 'EACCES')) await chmod(path, 0o666).catch(() => {})
    await retry(remove, delayMs)
  }
}

/**
 * 逐项删除一棵目录树，不跟随链接。一次只发一个文件操作：删几十万个文件时不占满 libuv 的线程池，
 * 主进程里加载界面资源、读写附件这些文件操作不会排在它后面干等。只读目录先加上属主权限再删里面的东西。
 */
export async function removeTree(path: string, retryDelayMs = 200): Promise<void> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return
    throw error
  }
  if (!info.isDirectory()) {
    await removeFile(path, retryDelayMs)
    return
  }
  if (posix && (info.mode & 0o700) !== 0o700) await chmod(path, (info.mode & 0o777) | 0o700)
  for (const name of await retry(() => readdir(path), retryDelayMs)) await removeTree(join(path, name), retryDelayMs)
  await retry(async () => {
    try {
      await rmdir(path)
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error
    }
  }, retryDelayMs)
}

/** 删掉目录根下除 keep 以外的条目；目录不存在算已清空 */
export async function clearDataDir(dir: string, keep: string[], retryDelayMs = 200): Promise<void> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return
    throw error
  }
  const kept = new Set(keep)
  for (const name of names) {
    if (!kept.has(name)) await removeTree(join(dir, name), retryDelayMs)
  }
}

/**
 * 清掉目标里归迁移所有的东西：整个暂存目录、未完成标识里记下的已挪到根下的条目，以及根下可清理的残留（写入探测、系统杂项）。
 * 不认识的条目一律不动，哪怕名字和数据目录里的一样：没有挪到根下之前，复制的东西只在暂存目录里。
 * 迁移窗口占着的临时目录（.migration/shell）不删；未完成标识最后删（keepMarker 时留着），清理半途失败时它还在，这份半截副本不会被认成数据；
 * 根下还剩不归迁移所有的条目时标识也留着。
 */
async function clearMigrationContent(dir: string, keepMarker: boolean, retryDelayMs: number): Promise<void> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return
    throw error
  }
  const promoted = new Set(readIncomplete(dir)?.promoted ?? [])
  await removeTree(stagingDir(dir), retryDelayMs)
  for (const name of names) {
    if (name === MIGRATION_DIR || name === INCOMPLETE_FILE) continue
    if (promoted.has(name) || isLeftover(name)) await removeTree(join(dir, name), retryDelayMs)
  }
  if (!keepMarker && !foreignEntries(dir).length) await removeTree(join(dir, INCOMPLETE_FILE), retryDelayMs)
}

/** 回滚、或下次启动时接着清掉半截副本；只删暂存目录和记下的条目，未完成标识最后删 */
export function clearPartialCopy(dir: string, retryDelayMs = 200): Promise<void> {
  return clearMigrationContent(dir, false, retryDelayMs)
}

/**
 * 把一个顶层条目从暂存目录挪到目标根下：同一个盘上只是改名，被短暂占用时多等一会儿。
 * Linux 上把目录挪到另一个上级目录要能改写它自己的 ..：没有属主写权限的目录先加上，挪完改回
 */
async function moveIntoPlace(from: string, to: string, retryDelayMs: number): Promise<void> {
  let restore: number | null = null
  if (posix) {
    const info = await lstat(from)
    if (info.isDirectory() && (info.mode & 0o200) === 0) {
      restore = info.mode & 0o777
      await chmod(from, restore | 0o200)
    }
  }
  await retry(() => rename(from, to), retryDelayMs, MOVE_ATTEMPTS)
  if (restore !== null) await chmod(to, restore)
}

/**
 * 核对过的副本从暂存目录挪到位：先确认根下没有同名条目（复制期间用户放进去的，不能覆盖），
 * 再把要挪的名字（连同随后要写的数据目录标识）记进未完成标识，最后逐个改名。中途失败时记下的名字就是要清掉的全部
 */
async function promote(pending: PendingMigration, staging: string, retryDelayMs: number): Promise<void> {
  const names = await readdir(staging)
  if (names.some((name) => existsSync(join(pending.to, name)))) throw new CodedError(ErrorCode.dataLocationNotEmpty)
  writeIncomplete(pending.to, { id: pending.id, promoted: [...names, MARKER_FILE] })
  for (const name of names) await moveIntoPlace(join(staging, name), join(pending.to, name), retryDelayMs)
}

/**
 * 迁移窗口开始复制前重新校验目标：确认之后到这里隔着一次重启，中途崩溃时可能隔得更久，目标可能被改动。
 * 目标必须还是一个真实目录（不是链接）、按真实路径不和源目录嵌套、不是删到一半的旧目录，
 * 根下只有可清理的残留或之前挪到位、记在未完成标识里的条目；否则一个文件都不动，放弃这次迁移。
 */
async function recheckTarget(pending: PendingMigration): Promise<void> {
  let info
  try {
    info = await lstat(pending.to)
  } catch (error) {
    throw new CodedError(ErrorCode.dataLocationUnavailable, error)
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new CodedError(ErrorCode.dataLocationNotEmpty)
  if (samePath(pending.to, pending.from) || insidePath(pending.to, pending.from) || insidePath(pending.from, pending.to)) throw new CodedError(ErrorCode.dataLocationNested)
  if (isBeingDeleted(pending.to)) throw new CodedError(ErrorCode.dataLocationBusy)
  if (foreignEntries(pending.to).length) throw new CodedError(ErrorCode.dataLocationNotEmpty)
}

export interface MigrationPaths {
  defaultDir: string
  /** 位置记录文件 */
  locationFile: string
}

export function migrationFailureCode(mode: PendingMigration['mode'], error: unknown): ErrorCode {
  return errorCode(error) ?? (mode === 'copy' ? ErrorCode.dataLocationCopyFailed : ErrorCode.dataLocationUnavailable)
}

export interface MigrationOutcome {
  record: LocationRecord
  report?: TransferReport
  /** 失败或取消的原因；成功时没有 */
  error?: unknown
  /** 位置记录写不进去（系统盘满或没有权限）：pending 还在，重启只会再迁一次，调用方不应自动重启 */
  recordError?: unknown
  /** 回滚没删干净的原因；半截副本带着未完成标识留着，下次启动接着删 */
  rollbackError?: unknown
}

/**
 * 执行一次待定迁移并写回位置记录。成功：切到新位置，按选择登记旧数据的删除；失败或取消：清掉复制了一半的内容，
 * 位置保持不变。两种结果都清除 pending，下次启动按新记录走。
 * 不迁移、重新开始（fresh）时目标的准备和复制一样，只是不复制：源目录一个字节都不读，所以也不等发起迁移的实例退出。
 */
export async function performMigration(pending: PendingMigration, record: LocationRecord, paths: MigrationPaths, options: TransferOptions = {}): Promise<MigrationOutcome> {
  const { retryDelayMs = 200 } = options
  const { pending: _pending, ...base } = record
  // 同一个目标的旧残留由这次迁移接手（成功就是当前数据，失败会重新登记），其他目标的照旧留着
  const otherDiscards = (base.discard ?? []).filter((task) => !samePath(task.dir, pending.to))
  let report: TransferReport | undefined
  let dataId: string
  // 目标校验通过、开始往里写之后才需要回滚；校验没过时目标里的东西一个都不能动
  let prepared = false
  try {
    if (pending.mode !== 'adopt') {
      if (pending.mode === 'copy' && pending.pid && pending.pid !== process.pid && !requestedLongAgo(pending)) await waitForExit(pending.pid, options)
      await recheckTarget(pending)
      prepared = true
      // 先清掉之前没复制完的内容（重新开始时更不能把它们带进新数据），再写这次的未完成标识（之前留下的标识清理时一直在）
      await clearMigrationContent(pending.to, true, retryDelayMs)
      writeIncomplete(pending.to, { id: pending.id, promoted: [] })
      if (pending.mode === 'copy') {
        // 复制只往暂存目录里写，核对完才挪到位：没复制完的东西不会出现在用户能看到的目录里
        const staging = stagingDir(pending.to)
        await mkdir(staging, { recursive: true })
        report = await copyDataDir(pending.from, staging, { ...options, linkRoot: pending.to })
        await promote(pending, staging, retryDelayMs)
      } else {
        writeIncomplete(pending.to, { id: pending.id, promoted: [MARKER_FILE] })
      }
      // 未完成标识等位置记录切过来之后再删：记录写不进去（或在这之间断电）时，下次启动认得出这是没切过去的副本，清掉重来
      dataId = writeMarker(pending.to).dataId
    } else {
      if (!looksLikeData(pending.to)) throw new CodedError(ErrorCode.dataLocationNotData)
      dataId = (readMarker(pending.to) ?? writeMarker(pending.to)).dataId
    }
  } catch (error) {
    let rollbackError: unknown
    if (prepared) {
      try {
        await clearPartialCopy(pending.to, retryDelayMs)
      } catch (clearError) {
        rollbackError = clearError
      }
    }
    const next: LocationRecord = {
      ...base,
      // 迁移窗口的临时目录这时还被占用，下次正常启动删一次；目录是这次建的就连目录一起收掉。
      // 回滚没删干净时半截副本带着未完成标识，下次启动按标识里记下的范围接着删
      discard: [...otherDiscards, { dir: pending.to, created: pending.mode !== 'adopt' && pending.createdTarget }],
      lastResult: { ok: false, code: migrationFailureCode(pending.mode, error), from: pending.from, to: pending.to, finishedAt: new Date().toISOString() },
    }
    try {
      writeLocationRecord(paths.locationFile, next)
    } catch (recordError) {
      return { record: next, error, recordError, rollbackError }
    }
    return { record: next, error, rollbackError }
  }
  // 搬回一个还没删掉的旧位置时，它已经是当前数据，不能再删。
  // 复制成功时，原来“迁到源目录后再删”的旧数据，内容已经随源目录一起核对着复制过来：改成迁到这里后删，
  // 不然它们在新位置上永远不会执行，用户选过的删除就悄悄落空了。直接使用已有数据、重新开始时目标里没有源目录的数据，保持原样。
  // 删除原位置的数据也只在复制成功后登记：重新开始时原位置是那份数据唯一的去处
  const cleanup: CleanupTask[] = (base.cleanup ?? [])
    .filter((task) => !samePath(task.dir, pending.to))
    .map((task) => (pending.mode === 'copy' && samePath(task.for, pending.from) ? { dir: task.dir, for: pending.to } : task))
  if (pending.mode === 'copy' && pending.deleteSource) cleanup.push({ dir: pending.from, for: pending.to })
  const next: LocationRecord = {
    version: 1,
    ...(samePath(pending.to, paths.defaultDir) ? {} : { dataDir: pending.to }),
    dataId,
    ...(cleanup.length ? { cleanup } : {}),
    ...(otherDiscards.length ? { discard: otherDiscards } : {}),
    lastResult: { ok: true, from: pending.from, to: pending.to, finishedAt: new Date().toISOString(), ...(report?.skippedLinks.length ? { skippedLinks: report.skippedLinks.length } : {}) },
  }
  try {
    writeLocationRecord(paths.locationFile, next)
  } catch (recordError) {
    // 复制和核对都已完成，不删副本：pending 还在，未完成标识也还在，下次启动会清掉它重新复制
    return { record: next, report, error: recordError, recordError }
  }
  if (pending.mode !== 'adopt') {
    try {
      await retry(() => rm(join(pending.to, INCOMPLETE_FILE), { force: true }), retryDelayMs)
    } catch {
      // 记录已经指向新位置，标识删不掉不影响使用：下次正常启动时会删掉
    }
  }
  return { record: next, report }
}

/**
 * 迁移成功后删除旧位置。路径来自位置记录，删之前再确认一遍：不是盘符根、与当前数据目录互不包含、
 * 认得出是 MonkeyAI 的数据（或是之前开始删、还没删完的旧目录）。
 * 动任何东西之前先写下“删除中”标识，它最后才删：删到一半失败或重启后，这个目录不会再被当成数据切回去，下次启动接着删。
 */
export async function removeOldData(task: CleanupTask, context: { currentDir: string }, retryDelayMs = 200): Promise<void> {
  const dir = resolve(task.dir)
  if (dirname(dir) === dir) throw new Error(`refusing to delete a filesystem root: ${dir}`)
  if (samePath(dir, context.currentDir) || insidePath(dir, context.currentDir) || insidePath(context.currentDir, dir)) throw new Error(`refusing to delete the current data directory: ${dir}`)
  if (!existsSync(dir)) return
  const resuming = isBeingDeleted(dir)
  if (!resuming && !looksLikeData(dir)) throw new Error(`refusing to delete a folder that is not MonkeyAI data: ${dir}`)
  if (!resuming) writeFileSync(join(dir, DELETING_FILE), task.for)
  await clearDataDir(dir, [DELETING_FILE], retryDelayMs)
  await removeTree(dir, retryDelayMs)
}
