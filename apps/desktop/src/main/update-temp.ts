/**
 * [INPUT]: 依赖 Node 的 Windows 路径规则、文件系统，以及调用方给的卷标识、真实路径与剩余空间查询。
 * [OUTPUT]: 提供 chooseInstallerTemp、prepareInstallerTemp、restoreInheritedTemp、sweepInstallerTemp 与安装器临时目录的命名。
 * [POS]: Windows 更新安装器的临时目录策略（docs/WINDOWS-UPDATE-HARDENING-PLAN.md 4.1 与第 9 节）；
 *        updater.ts 在启动安装器前调用，index.ts 在启动时还原从安装器继承来的临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { lstatSync, mkdirSync, readdirSync, rmdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'

// NSIS 的旧版卸载程序用 Rename 把安装目录里的文件挪进 $PLUGINSDIR（在 %TEMP% 下）。同一个卷上这是真正的改名，
// 运行中的 exe 也挪得走；跨卷时 MoveFile 退化成复制加删除，源文件删不掉也报成功，被占用的旧 exe 就留在原地，
// 随后的复制撞上它，安装器落到非原子的覆盖，装出 exe 旧、app.asar 新的半成品。
// 安装器的临时目录放到安装目录所在卷上，改名才重新是原子的。
//
// 目录的路径不能以安装目录的路径开头：上游的进程检查按「路径以安装目录开头」结束进程，PowerShell 那支不排除自己。
// 旧版卸载程序就从这个目录里运行，撞上前缀它会把自己结束掉，卸载失败、更新中止。

/** 7z 本体、解压中转、新旧文件并存，大致是安装包的四倍，再留一点余量 */
const SPACE_FACTOR = 4
const SPACE_MARGIN = 256 * 1024 * 1024
/** NSIS 的 $PLUGINSDIR 由 GetTempFileName 生成（nsXXXX.tmp）；卸载程序不带 _?= 时复制到 ~nsuX.tmp */
const NSIS_TEMP_ENTRY = /^(?:ns|~nsu)[0-9a-z]*\.tmp$/i
/** installerTempName 的样子：启动时据此认出继承来的临时目录 */
const INSTALLER_TEMP_DIR = /^_.+-update-temp$/i
/** 正在运行的安装器的临时目录这段时间里还在变；只收拾比这更旧的，免得删掉别人正在用的文件 */
export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000
/** 切换前的 TMP、TEMP：和切换后的值一起交给安装器，它卸载完旧版就还原，再打开的应用不继承那个目录 */
export const RESTORE_TMP = 'MONKEYAI_RESTORE_TMP'
export const RESTORE_TEMP = 'MONKEYAI_RESTORE_TEMP'

/** 按产品区分，MonkeyAI 与 MonkeyAI Legacy 装在同一个父目录时互不干扰；下划线开头，不以产品名开头 */
export function installerTempName(product: string): string {
  return `_${product}-update-temp`
}

/** 放在安装目录旁边而不是里面：里面的东西会被旧版卸载程序一起挪走 */
export function installerTempDir(installDir: string, product: string): string {
  return win32.join(win32.dirname(trimSeparators(installDir)), installerTempName(product))
}

/** 与 GetTempPath 的顺序一致：先 TMP 再 TEMP */
export function systemTempDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TMP || env.TEMP || tmpdir()
}

export interface InstallerTempInput {
  /** 安装目录，与注册表里记的、NSIS 的 $INSTDIR 一致 */
  installDir: string
  product: string
  systemTemp: string
  installerSize: number
  /** 卷标识，Windows 上 statSync().dev 是卷序列号，经过目录联接时取的是真实所在的卷；取不到返回 null */
  volume: (path: string) => number | null
  /** 解开目录联接后的真实路径 */
  realpath: (path: string) => string
  freeSpace: (path: string) => number | null
}

export type InstallerTempChoice =
  | { dir: string; reason: 'cross-volume'; free: number | null }
  | { dir: null; reason: 'same-volume' | 'no-space' | 'unknown-volume' | 'name-conflict' | 'volume-mismatch' }

function trimSeparators(path: string): string {
  return win32.normalize(path).replace(/(?<=[^:])[\\/]+$/, '')
}

/** dir 之下的任何路径都以 prefix 开头：与上游 PowerShell 的 StartsWith 一样不分大小写、不看分隔符 */
function underPrefix(dir: string, prefix: string): boolean {
  return (trimSeparators(dir) + '\\').toLowerCase().startsWith(trimSeparators(prefix).replace(/\\$/, '').toLowerCase())
}

/** 安装目录与系统临时目录不在同一个卷上时，给安装器一个与安装目录同卷的临时目录；其余情况沿用系统临时目录 */
export function chooseInstallerTemp(input: InstallerTempInput): InstallerTempChoice {
  const installVolume = input.volume(input.installDir)
  const tempVolume = input.volume(input.systemTemp)
  if (installVolume === null || tempVolume === null) return { dir: null, reason: 'unknown-volume' }
  if (installVolume === tempVolume) return { dir: null, reason: 'same-volume' }
  // 安装目录本身是目录联接时，它的父目录可能在另一个卷上：放到真实位置旁边
  let real = input.installDir
  try {
    real = input.realpath(input.installDir)
  } catch {
    // 解不开就按原路径
  }
  const dir = installerTempDir(real, input.product)
  if ([input.installDir, real].some(prefix => underPrefix(dir, prefix))) return { dir: null, reason: 'name-conflict' }
  // 查不到剩余空间时不拦（兼容版的 Node 16 没有 statfs），与数据位置迁移的约定一致
  const free = input.freeSpace(dir)
  if (free !== null && free < input.installerSize * SPACE_FACTOR + SPACE_MARGIN) return { dir: null, reason: 'no-space' }
  return { dir, reason: 'cross-volume', free }
}

/**
 * 建好选定的目录，返回交给安装器的环境：TMP、TEMP 指向它，原值放在 MONKEYAI_RESTORE_* 里。
 * 建出来的目录不在安装目录所在的卷上（挂载点之类）时不切换，返回 null。只算环境，不改调用方的 process.env。
 */
export function prepareInstallerTemp(choice: InstallerTempChoice, input: Pick<InstallerTempInput, 'installDir' | 'volume'>, env: NodeJS.ProcessEnv = process.env): { env: Record<string, string> | null; reason: InstallerTempChoice['reason'] } {
  if (!choice.dir) return { env: null, reason: choice.reason }
  mkdirSync(choice.dir, { recursive: true })
  if (input.volume(choice.dir) !== input.volume(input.installDir)) {
    try {
      rmdirSync(choice.dir)
    } catch {
      // 留着空目录，启动后的收拾会删
    }
    return { env: null, reason: 'volume-mismatch' }
  }
  const original = systemTempDir(env)
  return {
    env: { TMP: choice.dir, TEMP: choice.dir, [RESTORE_TMP]: env.TMP || original, [RESTORE_TEMP]: env.TEMP || original },
    reason: choice.reason,
  }
}

function isInstallerTempPath(path: string): boolean {
  return INSTALLER_TEMP_DIR.test(win32.basename(trimSeparators(path)))
}

/**
 * 由安装器打开的应用（安装器找不到桌面外壳时直接启动它）会继承安装器的环境。新安装器在卸载完旧版后已经还原，
 * 兼容版和旧安装器不会：启动时 TMP、TEMP 还指着安装器临时目录就按 MONKEYAI_RESTORE_* 还原，并去掉这两个变量，免得再传给子进程。
 */
export function restoreInheritedTemp(env: NodeJS.ProcessEnv = process.env): boolean {
  const originals: Record<'TMP' | 'TEMP', string | undefined> = { TMP: env[RESTORE_TMP], TEMP: env[RESTORE_TEMP] }
  delete env[RESTORE_TMP]
  delete env[RESTORE_TEMP]
  let restored = false
  for (const name of ['TMP', 'TEMP'] as const) {
    const current = env[name]
    const original = originals[name]
    if (original && current && isInstallerTempPath(current) && !isInstallerTempPath(original)) {
      env[name] = original
      restored = true
    }
  }
  return restored
}

/**
 * 收拾上次安装留下的 NSIS 临时目录，目录空了连它一起删。只动 NSIS 自己命名、且一段时间没再变过的条目：
 * 新近的可能属于正在运行的安装器，它退出时自己会删。仍被占用的文件留到下次。
 */
export async function sweepInstallerTemp(dir: string, { now = Date.now(), minAgeMs = SWEEP_MIN_AGE_MS }: { now?: number; minAgeMs?: number } = {}): Promise<void> {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (!NSIS_TEMP_ENTRY.test(name)) continue
    const path = join(dir, name)
    let modified: number
    try {
      modified = lstatSync(path).mtimeMs
    } catch {
      continue
    }
    if (now - modified < minAgeMs) continue
    await rm(path, { recursive: true, force: true, maxRetries: 2 }).catch(() => {})
  }
  try {
    rmdirSync(dir)
  } catch {
    // 还有占用中的文件、新近的条目或别的东西：留着
  }
}
