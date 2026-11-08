/**
 * [INPUT]: 依赖随包的 fileshare.node（HarmonyOS libohfileshare 的 persist/activate/check）与 runtime 的项目/会话列表。
 * [OUTPUT]: 提供 persistFileAccess()、activatePersistedAccess() 与 restoreProjectAccess()：
 *           前者在 picker 返回后固定授权，后两者在启动后把已选目录的持久授权重新激活。
 * [POS]: 鸿蒙专属的权限恢复层。dialog.showOpenDialog 选的目录只是临时授权，C++ 层的
 *        DialogAdapter 会 persistPermission，但重启后没有任何人调 activatePermission
 *        —— Electron 只在下载/书签/扩展三个内置场景做，应用自己的目录不在其中。
 *        没有这一步，上一次选过的目录在重启后访问就是 EACCES
 *        （会话里表现为 initialize tool context: open work directory root … operation not permitted）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { writeLog } from './logging'
import { OHOS_BIN_DIR } from './runtime-bin'
import { runtimeRequest } from './runtime'

/** 应用沙箱内的目录不需要授权：会话的默认工作区就在这里 */
const SANDBOX_PREFIXES = ['/data/storage/', '/data/app/el2/', '/data/app/el1/']

/**
 * 系统路径 → fileshare URI。
 * picker 返回的是 `/storage/Users/currentUser/…` 这类路径（ArkTS 侧用 FileUri(path).path
 * 从 `file://docs/storage/…` 转出来的），activatePermission 需要原始 URI，所以补回前缀。
 */
function toUri(path: string): string {
  if (path.startsWith('file://')) return path
  return `file://docs${path}`
}

interface PolicyResult { ok: boolean; errors: { uri: string; code: number }[] }

interface FileShareModule {
  /** level 与 hilog 的 LogLevel 对齐：3=INFO 4=WARN 5=ERROR */
  log(level: number, message: string): void
  check(uris: string[]): boolean[]
  persist(uris: string[]): PolicyResult
  activate(uris: string[]): PolicyResult
}

function isOhos(): boolean {
  // Platform 类型不含 'ohos'（鸿蒙运行时确实返回 'ohos'），用 string 比较绕过收窄
  return (process.platform as string) === 'ohos'
}

function loadModule(): FileShareModule | undefined {
  try {
    return require(join(OHOS_BIN_DIR, 'fileshare.node')) as FileShareModule
  } catch (error) {
    writeLog('warn', 'main', `加载 fileshare.node 失败，跳过目录授权处理：${String(error)}`)
    return undefined
  }
}

/**
 * 同时写 main.log 与 hilog。main.log 是主通道（鸿蒙上 logs/ 已放到 755/644，hdc 可读）；
 * hilog 是备用通道，符号找不到时静默跳过，不影响主流程。
 */
function note(fileshare: FileShareModule | undefined, level: 'info' | 'warn' | 'error', message: string): void {
  writeLog(level, 'main', message)
  if (!fileshare) return
  try {
    fileshare.log(level === 'info' ? 3 : level === 'warn' ? 4 : 5, message)
  } catch {
    // 诊断不能反过来打断主流程
  }
}

/**
 * 把一组目录的持久授权重新激活，返回逐个结果。
 * 只处理沙箱外的系统路径：沙箱内的目录本来就有权限，调用还会白报 INVALID_PATH。
 */
function activateAll(fileshare: FileShareModule, directories: string[]): { granted: number; total: number } {
  const subjects = directories.filter(path => path.startsWith('/') && !SANDBOX_PREFIXES.some(prefix => path.startsWith(prefix)))
  const skipped = directories.filter(path => !subjects.includes(path))
  if (skipped.length > 0) note(fileshare, 'info', `目录授权恢复：跳过沙箱内目录 ${skipped.join(', ')}`)
  if (subjects.length === 0) {
    note(fileshare, 'info', '目录授权恢复：没有需要授权的沙箱外目录')
    return { granted: 0, total: 0 }
  }

  const uris = subjects.map(toUri)

  // 这里只用来判断「有没有持久化记录」，它不代表当前进程已经激活。
  // 之前用它做短路条件是错的：check 为 true 时 activate 一次都没被调用过。
  try {
    const persisted = fileshare.check(uris)
    const detail = uris.map((uri, index) => `${uri}=${persisted[index] ? '已持久化' : '未持久化'}`).join(' ')
    note(fileshare, 'info', `目录授权恢复：持久化记录 ${detail}`)
  } catch (error) {
    note(fileshare, 'warn', `检查持久化记录失败：${String(error)}`)
  }

  // 无条件激活：激活是进程级动作，每次启动都必须重新做一遍。
  let result: PolicyResult
  try {
    result = fileshare.activate(uris)
  } catch (error) {
    note(fileshare, 'error', `激活目录授权时出错：${String(error)}`)
    return { granted: 0, total: uris.length }
  }

  for (const failure of result.errors) {
    // code 4 = PERMISSION_NOT_PERSISTED：这个目录没有持久化记录（旧版本选的），
    // 只能靠用户重新选一次文件夹把临时授权换成持久授权。
    note(fileshare, 'warn', `目录授权激活失败 ${failure.uri}（code ${failure.code}）：需要重新选择该文件夹一次`)
  }

  // 激活只是系统侧的开关，真正能不能读要自己试一次。
  // 主进程能读但子进程不能，就说明激活的作用域不是整个应用。
  for (const path of subjects) {
    let readable = false
    try {
      readdirSync(path)
      readable = true
    } catch {
      readable = false
    }
    note(fileshare, readable ? 'info' : 'warn', `目录授权恢复：主进程访问 ${path} ${readable ? '成功' : '被拒绝'}`)
  }

  const granted = uris.length - result.errors.length
  note(fileshare, result.ok ? 'info' : 'warn', `目录授权恢复完成：激活 ${granted}/${uris.length} 个`)
  return { granted, total: uris.length }
}

interface ProjectEntry { cwd: string }
interface SessionListEntry { cwd: string }

/**
 * 需要授权的目录：项目目录 + 会话工作目录。
 * 会话工作目录是这次 bug 的实际来源 —— 用户没建项目，直接在对话里选了文件夹，
 * 目录只记在会话上，项目列表是空的。
 */
async function directoriesInUse(): Promise<string[]> {
  const [projects, sessions] = await Promise.all([
    runtimeRequest<ProjectEntry[]>(M.projectsList.name, {}).catch(() => [] as ProjectEntry[]),
    runtimeRequest<{ sessions: SessionListEntry[] }>('session/list', {}).catch(() => ({ sessions: [] as SessionListEntry[] })),
  ])
  const paths = [
    ...projects.map(project => project.cwd),
    ...(sessions.sessions ?? []).map(session => session.cwd),
  ]
  const unique = [...new Set(paths.filter(path => typeof path === 'string' && path.startsWith('/')))]
  writeLog('info', 'main', `目录授权来源：项目 ${projects.length} 个 [${projects.map(p => p.cwd).join(', ')}]，会话 ${sessions.sessions?.length ?? 0} 个 [${(sessions.sessions ?? []).map(s => s.cwd).join(', ')}]，去重后 ${unique.length} 个目录 [${unique.join(', ')}]`)
  return unique
}

let restoring: Promise<void> | undefined
let restored = false

/**
 * runtime 就绪后调用。同一个进程里只成功跑一次；失败不置位，下次 runtime 重连会重试。
 * 并发调用共用同一个 Promise，避免启动和重连同时触发两遍。
 */
export function restoreProjectAccess(): Promise<void> {
  // 只处理打包的鸿蒙版：开发版的项目目录在宿主文件系统上，没有沙箱授权这回事。
  if (!isOhos() || !app.isPackaged) return Promise.resolve()
  if (restored) return Promise.resolve()
  restoring ??= run().finally(() => { restoring = undefined })
  return restoring
}

async function run(): Promise<void> {
  const fileshare = loadModule()
  if (!fileshare) return
  note(fileshare, 'info', '目录授权恢复：开始')
  try {
    const directories = await directoriesInUse()
    if (directories.length === 0) {
      note(fileshare, 'info', '目录授权恢复：没有需要授权的目录')
      restored = true
      return
    }
    activateAll(fileshare, directories)
    restored = true
  } catch (error) {
    note(fileshare, 'warn', `读取目录列表失败，稍后重试：${String(error)}`)
  }
}

/** 启动后重新激活指定目录。扩展导出目录不在项目列表里，不能只靠 restoreProjectAccess */
export function activatePersistedAccess(directories: string[]): void {
  if (!isOhos() || !app.isPackaged || directories.length === 0) return
  const fileshare = loadModule()
  if (!fileshare) return
  activateAll(fileshare, directories)
}

/** picker 刚返回时补一次持久化：web_engine 侧那次是异步的，失败也无人可见 */
export function persistFileAccess(directories: string[]): void {
  if (!isOhos() || !app.isPackaged || directories.length === 0) return
  const fileshare = loadModule()
  if (!fileshare) return
  const uris = directories.filter(path => path.startsWith('/')).map(toUri)
  if (uris.length === 0) return
  try {
    const result = fileshare.persist(uris)
    note(fileshare, result.ok ? 'info' : 'warn', `目录授权持久化：${result.ok ? '成功' : JSON.stringify(result.errors)}`)
  } catch (error) {
    note(fileshare, 'error', `目录授权持久化出错：${String(error)}`)
  }
}
