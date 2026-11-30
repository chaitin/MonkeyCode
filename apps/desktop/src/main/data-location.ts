/**
 * [INPUT]: 依赖 Node 文件系统与路径；不依赖 Electron，主进程 ready 之前和测试里都能直接加载。
 * [OUTPUT]: 提供原始错误原因链。导出位置记录与各标识（数据目录、未完成、删除中）的读写、复制暂存目录、启动模式解析、迁移目标与已有数据的校验、保留位置、路径比较与数据目录统计。
 * [POS]: 自定义数据存储位置的纯逻辑边界（docs/DATA-LOCATION-PLAN.md）；复制与清理在 data-transfer.ts，Electron 装配在 data-storage.ts 与 data-migration.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DataLocationResult } from '@monkeyai/host-bridge'
import { CodedError, ErrorCode } from '@monkeyai/protocol'

// 数据目录标识：区分真正的数据目录与碰巧存在的空文件夹，也让“直接使用已有数据”认得出来
export const MARKER_FILE = '.monkeyai-data.json'
// 迁移开始时写进目标、位置记录切过去之后才删：中途断电、拔盘留下的半截副本带着它，不会被当成数据目录直接使用。
// 内容里记着已经挪到目标根下的条目名（见 IncompleteState）；清理半截副本时它最后删，清理半途失败时它还在
export const INCOMPLETE_FILE = '.monkeyai-incomplete'
// 开始删除旧数据前写进旧目录、整个目录删完才没：删到一半（失败、重启）的旧目录带着它，不能再被当成数据切回去
export const DELETING_FILE = '.monkeyai-deleting'
// 迁移用的临时目录放在目标的这个子目录下：shell 是迁移窗口的 Chromium 数据，copy 是复制的暂存区；复制、统计都跳过它
export const MIGRATION_DIR = '.migration'
const STAGING_DIR = 'copy'

/** 复制先进这个暂存目录，核对完再把顶层条目改名挪到目标根下：没复制完的东西只会出现在这里，不和用户能看到的目录混在一起 */
export const stagingDir = (to: string) => join(to, MIGRATION_DIR, STAGING_DIR)

/** copy：把当前数据复制过去；adopt：目标已是 MonkeyAI 数据目录，直接使用；fresh：不迁移，在空目标里从一份新数据开始 */
export type MigrationMode = 'copy' | 'adopt' | 'fresh'

export interface PendingMigration {
  id: string
  from: string
  to: string
  mode: MigrationMode
  /** 目标目录由这次迁移创建；失败时连目录一起收掉 */
  createdTarget: boolean
  deleteSource: boolean
  createdAt: string
  /** 发起迁移的实例；迁移窗口等它退干净再读源目录 */
  pid?: number
}

/** 迁移成功后待删除的旧数据；只在当前数据目录就是 for（那次迁移的目标）时才删 */
export interface CleanupTask {
  dir: string
  for: string
  error?: string
}

/**
 * 迁移失败后目标里要收拾的残留：迁移窗口的临时目录当时还被占用，留到下次正常启动删一次；
 * 回滚没删干净的半截副本带着未完成标识，标识里记着哪些归迁移所有，同样接着删
 */
export interface DiscardTask {
  dir: string
  /** 目标目录由那次迁移创建：删掉临时目录后变空就一并删除 */
  created: boolean
}

/** 未完成标识的内容：promoted 是已经（或马上要）从暂存目录挪到目标根下的顶层条目，清理时根下只认这些 */
export interface IncompleteState {
  id: string
  promoted: string[]
}

export interface LocationRecord {
  version: 1
  /** 省略表示默认位置 */
  dataDir?: string
  /** 与 dataDir 里 .monkeyai-data.json 的 dataId 对应 */
  dataId?: string
  pending?: PendingMigration
  cleanup?: CleanupTask[]
  discard?: DiscardTask[]
  lastResult?: DataLocationResult
}

export interface DataMarker {
  dataId: string
  createdAt: string
}

/** 位置记录和恢复界面的临时目录都不放进任何数据目录：用户删掉旧数据文件夹时，指向新位置的记录不能跟着没了 */
export interface LocationPaths {
  /** 位置记录 */
  file: string
  /** 位置不可用时恢复界面用的 userData（按用户私有，不放共享的系统临时目录） */
  recoveryDir: string
}

export interface LocationPathOptions {
  platform: NodeJS.Platform
  /** %LOCALAPPDATA%；只在 Windows 上用 */
  localAppData?: string
  /** 应用数据目录（Electron 的 appData） */
  appData: string
  /** 应用名：正式版 MonkeyAI，开发版 MonkeyAI Dev */
  name: string
}

/**
 * Windows：放进 %LOCALAPPDATA%\<应用名>\ 这个应用自己的文件夹。它不随漫游配置文件同步到别的机器（记录里是本机的绝对路径），
 * 也和 %APPDATA% 下的数据目录分开。其他平台应用数据目录下与应用同名的目录就是默认数据目录，只能放在它旁边。
 */
export function locationPaths(options: LocationPathOptions): LocationPaths {
  if (options.platform === 'win32' && options.localAppData) {
    const folder = join(options.localAppData, options.name)
    return { file: join(folder, 'data-location.json'), recoveryDir: join(folder, 'recovery') }
  }
  return { file: join(options.appData, `${options.name}.location.json`), recoveryDir: join(options.appData, `${options.name}.recovery`) }
}

const windows = process.platform === 'win32'

/**
 * 真实路径：沿着存在的上级目录取 realpath，再接上还不存在的部分。软链接、目录联接、Windows 的 8.3 短名
 * 都归一到同一个写法，安全检查不会因为换了个写法就认不出是同一个目录。
 */
export function canonicalPath(path: string): string {
  let current = resolve(path)
  const missing: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(current)
      return missing.length ? join(real, ...missing.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      missing.push(basename(current))
      current = parent
    }
  }
}

const key = (path: string) => {
  const value = canonicalPath(path)
  return windows ? value.toLowerCase() : value
}

export function samePath(a: string, b: string): boolean {
  return key(a) === key(b)
}

/** child 在 parent 里面（不含相等）；名字以 .. 开头的子目录（如 ..cache）也算在里面 */
export function insidePath(parent: string, child: string): boolean {
  const rel = relative(key(parent), key(child))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

// 杀毒软件扫描刚写的文件时，Windows 上读写会短暂报 EBUSY / EPERM / EACCES
const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES'])
const ATTEMPTS = 4

/** ready 之前只能同步等：Atomics.wait 不占 CPU */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 被短暂占用时等一下再读，不把一次扫描当成记录损坏 */
function readJsonPatiently(path: string): unknown {
  for (let attempt = 1; ; attempt++) {
    try {
      return readJson(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= ATTEMPTS || !code || !TRANSIENT.has(code)) throw error
      sleepSync(100 * attempt)
    }
  }
}

/**
 * 先写临时文件、落盘之后再改名：半截文件不会被当成有效记录，断电后也不会出现“改名生效、内容没写进去”的空记录。
 * 被短暂占用时重试，放弃时不留临时文件
 */
function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  const data = JSON.stringify(value, null, 2) + '\n'
  for (let attempt = 1; ; attempt++) {
    try {
      const fd = openSync(temp, 'w', 0o600)
      try {
        writeFileSync(fd, data)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(temp, path)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= ATTEMPTS || !code || !TRANSIENT.has(code)) {
        try {
          rmSync(temp, { force: true })
        } catch {
          // 连临时文件都删不掉时只能留着，原错误更重要
        }
        throw error
      }
      sleepSync(100 * attempt)
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const absolute = (value: unknown): value is string => isText(value) && isAbsolute(value)

function parsePending(value: unknown): PendingMigration | null {
  if (!isRecord(value)) return null
  const { id, from, to, mode, createdTarget, deleteSource, createdAt, pid } = value
  if (!isText(id) || !absolute(from) || !absolute(to) || (mode !== 'copy' && mode !== 'adopt' && mode !== 'fresh') || typeof createdTarget !== 'boolean' || typeof deleteSource !== 'boolean' || !isText(createdAt)) return null
  return { id, from, to, mode, createdTarget, deleteSource, createdAt, ...(typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? { pid } : {}) }
}

function parseCleanup(value: unknown): CleanupTask | null {
  if (!isRecord(value) || !absolute(value.dir) || !absolute(value.for)) return null
  return { dir: value.dir, for: value.for, ...(isText(value.error) ? { error: value.error } : {}) }
}

function parseDiscard(value: unknown): DiscardTask | null {
  if (!isRecord(value) || !absolute(value.dir) || typeof value.created !== 'boolean') return null
  return { dir: value.dir, created: value.created }
}

function parseResult(value: unknown): DataLocationResult | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean' || !isText(value.from) || !isText(value.to) || !isText(value.finishedAt)) return null
  return {
    ok: value.ok,
    from: value.from,
    to: value.to,
    finishedAt: value.finishedAt,
    ...(isText(value.code) ? { code: value.code } : {}),
    ...(typeof value.skippedLinks === 'number' && value.skippedLinks > 0 ? { skippedLinks: value.skippedLinks } : {}),
  }
}

/**
 * 决定数据在哪的字段（dataDir、dataId、pending）结构不对就整份作废（返回 null）：猜错比停下来问更糟。
 * 待删、待收拾和上次结果只影响清理与展示，形状不对的条目丢掉，不让整份记录作废；丢掉待删条目的结果是旧数据保留，是安全的一侧。
 */
export function parseLocationRecord(value: unknown): LocationRecord | null {
  if (!isRecord(value) || value.version !== 1) return null
  const record: LocationRecord = { version: 1 }
  if (value.dataDir !== undefined) {
    if (!absolute(value.dataDir)) return null
    record.dataDir = value.dataDir
  }
  if (value.dataId !== undefined) {
    if (!isText(value.dataId)) return null
    record.dataId = value.dataId
  }
  if (value.pending !== undefined) {
    const pending = parsePending(value.pending)
    if (!pending) return null
    record.pending = pending
  }
  const cleanup = Array.isArray(value.cleanup) ? value.cleanup.map(parseCleanup).filter((task) => task !== null) : []
  if (cleanup.length) record.cleanup = cleanup
  const discard = Array.isArray(value.discard) ? value.discard.map(parseDiscard).filter((task) => task !== null) : []
  if (discard.length) record.discard = discard
  if (value.lastResult !== undefined) {
    const result = parseResult(value.lastResult)
    if (result) record.lastResult = result
  }
  return record
}

/** 没有记录文件是正常情况（从没改过位置）；文件在但读不懂时 invalid 为真 */
export function readLocationRecord(file: string): { record: LocationRecord | null; invalid: boolean } {
  let raw: unknown
  try {
    raw = readJsonPatiently(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { record: null, invalid: false }
    return { record: null, invalid: true }
  }
  const record = parseLocationRecord(raw)
  return { record, invalid: record === null }
}

export function writeLocationRecord(file: string, record: LocationRecord): void {
  writeJsonAtomic(file, record)
}

/** 读不懂的记录在被覆盖前留一份，便于事后排查 */
export function backupLocationRecord(file: string): void {
  try {
    renameSync(file, `${file}.bak`)
  } catch {
    // 没有可备份的文件
  }
}

export function readMarker(dir: string): DataMarker | null {
  try {
    const value = readJsonPatiently(join(dir, MARKER_FILE))
    if (!isRecord(value) || !isText(value.dataId) || !isText(value.createdAt)) return null
    return { dataId: value.dataId, createdAt: value.createdAt }
  } catch {
    return null
  }
}

export function writeMarker(dir: string, dataId: string = randomUUID()): DataMarker {
  const marker = { dataId, createdAt: new Date().toISOString() }
  writeJsonAtomic(join(dir, MARKER_FILE), marker)
  return marker
}

/** 记下的条目名只能是目标根下的一个名字：清理时按它删，不能借路径分隔符或 .. 指到别处 */
const isRootEntryName = (name: string) => name !== '' && name !== '.' && name !== '..' && !/[\\/]/.test(name) && name !== MIGRATION_DIR && name !== INCOMPLETE_FILE

/**
 * 目录里的未完成标识；没有标识时为 null。读不出内容（被占用、格式不对）时按“有标识、根下一个都不认”处理：
 * 只会让清理更保守，不会多删
 */
export function readIncomplete(dir: string): IncompleteState | null {
  let value: unknown
  try {
    value = readJsonPatiently(join(dir, INCOMPLETE_FILE))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    return { id: '', promoted: [] }
  }
  if (!isRecord(value)) return { id: '', promoted: [] }
  const promoted = Array.isArray(value.promoted) ? value.promoted.filter((name): name is string => isText(name) && isRootEntryName(name)) : []
  return { id: isText(value.id) ? value.id : '', promoted }
}

export function writeIncomplete(dir: string, state: IncompleteState): void {
  writeJsonAtomic(join(dir, INCOMPLETE_FILE), state)
}

/** 旧数据删到一半的目录（删除失败或中途重启） */
export function isBeingDeleted(dir: string): boolean {
  return existsSync(join(dir, DELETING_FILE))
}

/**
 * 有标识，或同时有账号索引与 Chromium 的 Local State（标识出现之前的老数据），才算 MonkeyAI 的数据目录。
 * 带着“未完成”标识的半截副本、带着“删除中”标识的旧目录都不算。
 */
export function looksLikeData(dir: string): boolean {
  if (existsSync(join(dir, INCOMPLETE_FILE)) || isBeingDeleted(dir)) return false
  return readMarker(dir) !== null || (existsSync(join(dir, 'accounts.json')) && existsSync(join(dir, 'Local State')))
}

/** 保留文件系统错误与嵌套原因，供日志和恢复提示核对具体路径。 */
export function describeDataError(error: unknown): string {
  const parts: string[] = []
  for (let current: unknown = error; current && parts.length < 4; current = (current as { cause?: unknown }).cause) {
    parts.push(current instanceof Error ? current.message : String(current))
  }
  return parts.join(' <- ')
}

export type Startup =
  | { kind: 'env'; userData: string }
  | { kind: 'normal'; userData: string; source: 'default' | 'custom'; record: LocationRecord | null }
  | { kind: 'migrate'; userData: string; pending: PendingMigration; record: LocationRecord }
  | { kind: 'recover'; userData: string; reason: RecoverReason; dataDir: string | null; record: LocationRecord | null }

/** missing：找不到；mismatch：标识对不上；invalid：位置记录读不懂；deleting：删到一半的旧数据，或默认位置上没复制完的副本（挪不开） */
export type RecoverReason = 'missing' | 'mismatch' | 'invalid' | 'deleting'

export interface StartupOptions extends LocationPaths {
  /** MONKEYAI_USER_DATA */
  env?: string
  defaultDir: string
}

export const migrationShellDir = (to: string) => join(to, MIGRATION_DIR, 'shell')

/** 改名被短暂占用时重试：杀毒软件、索引服务正开着里面的文件 */
function renamePatiently(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= ATTEMPTS || !code || !TRANSIENT.has(code)) throw error
      sleepSync(100 * attempt)
    }
  }
}

/**
 * 没复制完的副本：带着未完成标识，又没有数据目录标识（标识要等复制、核对、挪到位都做完才写）。
 * 有标识的是已经复制完整、只差删掉未完成标识的那份，不算
 */
export function isUnfinishedCopy(dir: string): boolean {
  return existsSync(join(dir, INCOMPLETE_FILE)) && readMarker(dir) === null
}

/**
 * 默认位置上是一份不能用的数据：删到一半的旧数据（迁走时选了删除原位置、删到一半失败），或者迁回默认位置时没复制完的副本；
 * 之后新位置不可用，在恢复界面改用了默认位置（或位置记录丢了）。在它上面启动只会看到一份残缺的数据
 * （账号索引、Local State 可能不全，留下的加密凭据也解不开）：标为删除中、挪到旁边登记为待删，从一份新数据开始。
 * 先登记再挪，登记写不进去就不挪；挪不动时登记的路径不存在，删除时直接跳过。
 * 标不上、登记写不进去或挪不动时返回 null：由调用方进恢复界面，不在这份残缺数据上启动。
 * 登记前重新读一次记录：两个实例同时启动时，后写的一方不会把先挪开的那份登记冲掉。
 */
function setAsideUnusable(options: StartupOptions, record: LocationRecord | null): LocationRecord | null {
  const aside = `${options.defaultDir}.deleting-${randomUUID().slice(0, 8)}`
  const latest = readLocationRecord(options.file)
  const base = latest.invalid ? record : latest.record
  const next: LocationRecord = {
    ...(base ?? { version: 1 }),
    cleanup: [...(base?.cleanup ?? []).filter((task) => !samePath(task.dir, options.defaultDir)), { dir: aside, for: options.defaultDir }],
  }
  try {
    // 没复制完的副本认不出是数据：先标为删除中，挪开后才会被当成待删的旧数据接着删
    if (!isBeingDeleted(options.defaultDir)) writeFileSync(join(options.defaultDir, DELETING_FILE), options.defaultDir)
    writeLocationRecord(options.file, next)
    renamePatiently(options.defaultDir, aside)
    return next
  } catch {
    return null
  }
}

/**
 * 在 app ready 之前决定这次启动用哪个 userData。不会为 dataDir 建目录：Electron 的 setPath 不检查目录，
 * ready 时 Chromium 会把缺的目录递归建出来，用户看到的就是一份空数据，以为数据丢了。
 */
export function resolveStartup(options: StartupOptions): Startup {
  if (options.env) return { kind: 'env', userData: options.env }
  const recover = (reason: RecoverReason, dataDir: string | null, record: LocationRecord | null): Startup => {
    mkdirSync(options.recoveryDir, { recursive: true, mode: 0o700 })
    return { kind: 'recover', userData: options.recoveryDir, reason, dataDir, record }
  }
  const startDefault = (record: LocationRecord | null): Startup => {
    if (!isBeingDeleted(options.defaultDir) && !isUnfinishedCopy(options.defaultDir)) return { kind: 'normal', userData: options.defaultDir, source: 'default', record }
    const next = setAsideUnusable(options, record)
    return next ? { kind: 'normal', userData: options.defaultDir, source: 'default', record: next } : recover('deleting', options.defaultDir, record)
  }
  const { record: stored, invalid } = readLocationRecord(options.file)
  if (invalid) return recover('invalid', null, null)
  if (!stored) return startDefault(null)
  let record = stored
  if (record.pending) {
    const { pending, ...rest } = record
    if (isDirectory(pending.to)) {
      const userData = migrationShellDir(pending.to)
      try {
        mkdirSync(userData, { recursive: true })
        return { kind: 'migrate', userData, pending, record }
      } catch {
        // 目标在但写不进去（变成只读、权限被改）：和目标消失一样放弃，不让每次启动都卡在这里
      }
    }
    // 目标在重启前后消失了（移动硬盘被拔掉）或写不进去：放弃这次迁移，数据还在原处。
    // 复制了一半的目标带着“未完成”标识，之后再选这个位置时会被清掉重来，不会被当成数据
    record = { ...rest, lastResult: { ok: false, code: ErrorCode.dataLocationUnavailable, from: pending.from, to: pending.to, finishedAt: new Date().toISOString() } }
    try {
      writeLocationRecord(options.file, record)
    } catch {
      // 系统盘满了也照常从原位置启动；记录留到下次再改
    }
  }
  if (!record.dataDir || samePath(record.dataDir, options.defaultDir)) return startDefault(record)
  if (!isDirectory(record.dataDir)) return recover('missing', record.dataDir, record)
  // 删到一半的目录标识可能还在：同样不能用
  if (isBeingDeleted(record.dataDir)) return recover('deleting', record.dataDir, record)
  const marker = readMarker(record.dataDir)
  if (!marker || (record.dataId !== undefined && marker.dataId !== record.dataId)) return recover('mismatch', record.dataDir, record)
  return { kind: 'normal', userData: record.dataDir, source: 'custom', record }
}

export interface TargetContext {
  /** 当前数据目录 */
  currentDir: string
  defaultDir: string
  /** 新建数据目录的名字：正式版 MonkeyAI，开发版 MonkeyAI Dev */
  folderName: string
  /**
   * 数据目录既不能放进去、也不能把它们包进来的位置：安装目录、应用包、系统临时目录，以及位置记录和恢复用的临时目录
   * （位置记录被包进数据目录，删旧数据时会跟着没；恢复用的临时目录每次正常启动都会删掉）
   */
  reserved: string[]
}

export interface TargetChoice {
  target: string
  mode: 'copy' | 'adopt'
}

function directoryEntries(path: string): string[] {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

/** 网络路径：UNC（\\server\share 或 //server/share）。映射成盘符的网络盘在这里认不出来 */
export function isNetworkPath(path: string): boolean {
  return windows && (path.startsWith('\\\\') || path.startsWith('//'))
}

export interface ReservedOptions {
  /** 应用的可执行文件 */
  exe: string
  /** 系统临时目录 */
  temp: string
  platform: NodeJS.Platform
  locationFile: string
  recoveryDir: string
}

/**
 * 数据目录既不能放进去、也不能把它们包进来的位置：安装目录（更新和卸载会清掉）、macOS 的 .app 包、系统临时目录，
 * 以及位置记录和恢复用的临时目录（Windows 上选 %LOCALAPPDATA% 时，目标正好是位置记录所在的文件夹；恢复用的临时目录每次正常启动都会删掉）
 */
export function reservedLocations(options: ReservedOptions): string[] {
  const dirs = [dirname(options.exe), options.temp, options.locationFile, options.recoveryDir]
  const bundle = resolve(options.exe, '../../..')
  if (options.platform === 'darwin' && bundle.endsWith('.app')) dirs.push(bundle)
  return dirs
}

function checkReserved(target: string, reserved: string[]): void {
  if (reserved.some((path) => samePath(path, target) || insidePath(path, target) || insidePath(target, path))) throw new CodedError(ErrorCode.dataLocationReserved)
}

function checkPlacement(target: string, context: TargetContext): void {
  if (samePath(target, context.currentDir)) throw new CodedError(ErrorCode.dataLocationUnchanged)
  if (insidePath(target, context.currentDir) || insidePath(context.currentDir, target)) throw new CodedError(ErrorCode.dataLocationNested)
  checkReserved(target, context.reserved)
}

/**
 * 恢复界面重新指定数据文件夹前的检查，和设置里“直接使用已有数据”一样：不是网络路径、不在保留位置、
 * 不是删到一半的旧目录、认得出是 MonkeyAI 的数据、写得进去。保留位置里的数据（比如恢复用的临时目录）下次正常启动就会被删掉
 */
export function checkExistingData(dir: string, reserved: string[]): void {
  if (!isAbsolute(dir)) throw new CodedError(ErrorCode.invalidPath)
  if (isNetworkPath(dir)) throw new CodedError(ErrorCode.dataLocationNetwork)
  if (isBeingDeleted(dir)) throw new CodedError(ErrorCode.dataLocationBusy)
  checkReserved(dir, reserved)
  if (!looksLikeData(dir)) throw new CodedError(ErrorCode.dataLocationNotData)
  checkWritable(dir)
}

/**
 * 把用户选的文件夹变成实际的数据目录：选中的就是 MonkeyAI 数据目录时直接使用（adopt）；
 * 选中默认位置时迁回默认位置；否则在里面建 <folderName> 子目录，不把文件散在盘根或用户的文件夹里。
 */
export function chooseTarget(picked: string, context: TargetContext): TargetChoice {
  if (!isAbsolute(picked)) throw new CodedError(ErrorCode.invalidPath)
  if (isNetworkPath(picked)) throw new CodedError(ErrorCode.dataLocationNetwork)
  const folder = resolve(picked)
  if (!isDirectory(folder)) throw new CodedError(ErrorCode.invalidPath)
  if (samePath(folder, context.currentDir)) throw new CodedError(ErrorCode.dataLocationUnchanged)
  // 选中的本身就是 MonkeyAI 的目录（数据目录，或删到一半的旧目录）时就用它，不在里面再建子目录；
  // 用户先建好的同名空文件夹（或之前没复制完的副本）也直接用，不变成 MonkeyAI\MonkeyAI
  const prepared = basename(folder).toLowerCase() === context.folderName.toLowerCase() && foreignEntries(folder).length === 0
  const target = samePath(folder, context.defaultDir) || looksLikeData(folder) || isBeingDeleted(folder) || prepared ? folder : join(folder, context.folderName)
  const choice: TargetChoice = { target, mode: looksLikeData(target) ? 'adopt' : 'copy' }
  checkTarget(choice, context)
  return choice
}

// 系统往文件夹里自动放的文件：在资源管理器、访达里打开过空文件夹就会有，不算“已有内容”
const SYSTEM_JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
// 检查能否写入时建的探测文件和临时文件夹
const WRITE_TEST_PREFIX = '.monkeyai-write-test-'

/** 复制前目标根下允许已经存在、会被清掉的条目：迁移临时目录、写入探测文件、系统杂项 */
export function isLeftover(name: string): boolean {
  return name === MIGRATION_DIR || name === INCOMPLETE_FILE || SYSTEM_JUNK.has(name) || name.startsWith(WRITE_TEST_PREFIX)
}

/**
 * 目标根下不归迁移所有的条目：既不是可清理的残留，也不是迁移挪进去的东西。
 * 复制只往暂存目录里写，核对完才把顶层条目挪到根下，挪之前把名字记进未完成标识；根下只有记下的这些归迁移所有，
 * 其他名字都是用户放进去的（确认之后放进去的也一样），迁移和回滚都不能删。
 */
export function foreignEntries(target: string): string[] {
  const promoted = new Set(readIncomplete(target)?.promoted ?? [])
  return directoryEntries(target).filter((name) => !isLeftover(name) && !promoted.has(name))
}

/** 确认前再查一遍：从选择到确认之间目标可能被改动 */
export function checkTarget(choice: TargetChoice, context: TargetContext): void {
  // 删到一半的旧目录：账号和会话可能已经没了，既不能当已有数据切过去，也不能往里复制
  if (isBeingDeleted(choice.target)) throw new CodedError(ErrorCode.dataLocationBusy)
  checkPlacement(choice.target, context)
  if (choice.mode === 'adopt') {
    if (!looksLikeData(choice.target)) throw new CodedError(ErrorCode.dataLocationNotData)
    // 切过去之后数据都写在这里：只读介质、没有写权限、建不了符号链接的文件系统现在就拒绝，不等重启后才发现应用用不了
    checkWritable(choice.target)
    return
  }
  if (existsSync(choice.target)) {
    if (!isDirectory(choice.target)) throw new CodedError(ErrorCode.dataLocationNotEmpty)
    // 之前迁移中断留下的半截副本可以清掉重来；夹着别的文件就不行
    if (foreignEntries(choice.target).length) throw new CodedError(ErrorCode.dataLocationNotEmpty)
  }
  checkWritable(choice.target)
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    // 探测文件删不掉不影响结论；下次复制前会作为残留清掉
  }
}

/**
 * 确认能在目标里建文件：只读介质、权限不足、写保护都在这里发现，不留到迁移中途。
 * 目标还不存在时，在上级建一个临时文件夹来试，和确认后真正要做的一样（先建文件夹，再往里写）：
 * Windows 的系统盘根目录允许建文件夹、不允许直接建文件，直接在上级写文件会误判为不可写。
 */
export function checkWritable(target: string): void {
  if (existsSync(target)) {
    probeDirectory(target)
    return
  }
  let scratch: string
  try {
    scratch = mkdtempSync(join(dirname(target), WRITE_TEST_PREFIX))
  } catch (error) {
    throw new CodedError(ErrorCode.dataLocationNotWritable, error)
  }
  try {
    probeDirectory(scratch)
  } finally {
    try {
      rmSync(scratch, { recursive: true, force: true })
    } catch {
      // 刚建的空文件夹删不掉不影响结论
    }
  }
}

/**
 * 写一个探测文件再删掉。非 Windows 平台再建一个符号链接：Chromium 的单实例锁靠 userData 里的符号链接，
 * Linux 上 FAT32 / exFAT 建不了，数据放上去之后应用就再也打不开。
 */
function probeDirectory(dir: string): void {
  const probe = join(dir, `${WRITE_TEST_PREFIX}${randomUUID()}`)
  try {
    writeFileSync(probe, 'ok')
  } catch (error) {
    removeQuietly(probe)
    throw new CodedError(ErrorCode.dataLocationNotWritable, error)
  }
  if (!windows) {
    const link = `${probe}.link`
    try {
      symlinkSync(probe, link)
    } catch (error) {
      removeQuietly(probe)
      throw new CodedError(ErrorCode.dataLocationUnsupported, error)
    }
    removeQuietly(link)
  }
  removeQuietly(probe)
}

/** 目标所在磁盘的剩余空间；目标还不存在时向上找存在的目录 */
export function freeSpace(path: string): number | null {
  let current = resolve(path)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
  try {
    const stats = statfsSync(current)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return null
  }
}

/** 复制需要的空间：待复制大小加 5% 余量，再留 512 MiB 给新位置上的正常运行 */
export function requiredSpace(bytes: number): number {
  return Math.ceil(bytes * 1.05) + 512 * 1024 * 1024
}

// Chromium 可以重新生成的缓存：根目录与每个内嵌浏览器分区（Partitions/<名字>/）下都跳过
const CACHE_DIRS = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GrShaderCache', 'ShaderCache'])
// 根目录下不复制的：标识各自归属，迁移临时目录与未完成标识，崩溃转储，Chromium 进程锁，
// 以及系统杂项（复制期间访达、资源管理器可能在目标根下重新生成同名文件，挪到位时会撞上）
const ROOT_SKIP = new Set([MARKER_FILE, INCOMPLETE_FILE, DELETING_FILE, MIGRATION_DIR, 'Crashpad', 'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'lockfile', ...SYSTEM_JUNK])

/** parts 是相对数据目录根的路径分段 */
export function skippedInTransfer(parts: string[]): boolean {
  if (parts.length === 1) return ROOT_SKIP.has(parts[0]) || CACHE_DIRS.has(parts[0])
  return parts.length === 3 && parts[0] === 'Partitions' && CACHE_DIRS.has(parts[2])
}

export interface DataUsage {
  /** 整个目录 */
  bytes: number
  files: number
  /** 迁移时要复制的部分 */
  copyBytes: number
  copyFiles: number
}

/** 统计数据目录：不跟随链接；读不到的条目跳过，统计只用于展示和空间预估 */
export async function measureDataDir(dir: string, signal?: AbortSignal): Promise<DataUsage> {
  const usage: DataUsage = { bytes: 0, files: 0, copyBytes: 0, copyFiles: 0 }
  const walk = async (path: string, parts: string[], copied: boolean): Promise<void> => {
    if (signal?.aborted) throw new CodedError(ErrorCode.dataLocationCancelled)
    let entries
    try {
      entries = await readdir(path, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const childParts = [...parts, entry.name]
      const child = join(path, entry.name)
      const childCopied = copied && !skippedInTransfer(childParts)
      if (entry.isDirectory()) {
        await walk(child, childParts, childCopied)
      } else if (entry.isFile()) {
        let size = 0
        try {
          size = (await lstat(child)).size
        } catch {
          continue
        }
        usage.bytes += size
        usage.files += 1
        if (childCopied) {
          usage.copyBytes += size
          usage.copyFiles += 1
        }
      }
    }
  }
  await walk(dir, [], true)
  return usage
}
