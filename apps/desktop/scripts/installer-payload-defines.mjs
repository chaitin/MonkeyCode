/**
 * [INPUT]: 依赖 NSIS 编译期传入的版本、exe 文件名、本次架构的 7z 包路径或应用目录，MONKEYAI_INSTALLER_APP_DIR 覆盖，
 *          以及仓库共用的入口判断与 PE 版本资源解析。
 * [OUTPUT]: 生成一份 NSIS 定义：期望的 exe 文件版本（从本次构建的 exe 读出）与 app.asar 的 SHA-256；
 *           多架构或没有应用目录时按版本号推出前三段、标记跳过哈希，带预发布后缀时连版本也跳过。
 * [POS]: windows-installer.nsh 在编译安装器时经 !system 调用；安装时据此核对装上的 exe 和 app.asar 来自同一次构建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs as parseCommandLine } from 'node:util'
import { isMain } from '../../../scripts/is-main.mjs'
import { peFileVersion } from '../../../scripts/pe-file.mjs'

// electron-builder 把每个架构的应用目录打成 <输出目录>/<名字>-<版本>-<架构>.nsis.7z，应用目录就在同一个输出目录下
const UNPACKED = { x64: 'win-unpacked', arm64: 'win-arm64-unpacked', ia32: 'win-ia32-unpacked' }
/** NSIS 的整数是有符号 32 位 */
const signed = value => value | 0

/** windows-installer.nsh 传入的参数；拼错的名字直接报错，不能悄悄跳过 exe 版本与 app.asar 的核对 */
const OPTIONS = Object.fromEntries(['version', 'out', 'exe', 'app-dir', 'x64', 'arm64', 'ia32'].map(name => [name, { type: 'string' }]))

export function parseArgs(argv) {
  return { ...parseCommandLine({ args: argv, options: OPTIONS, strict: true, allowPositionals: false }).values }
}

/** 版本号的三段；带预发布或构建后缀时 prerelease 为真（electron-builder 写 exe 版本时会把「2-beta」变成 0，推不出来） */
export function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)([-+].*)?$/.exec(version ?? '')
  if (!match) throw new Error(`version must look like major.minor.patch: ${version}`)
  const [major, minor, patch] = match.slice(1, 4).map(Number)
  if ([major, minor, patch].some(part => part > 0xffff)) throw new Error(`version parts must fit in 16 bits: ${version}`)
  return { major, minor, patch, prerelease: Boolean(match[4]) }
}

/** 本次安装器对应的应用目录：显式指定优先；只有一个架构时由 7z 包的位置推出；多架构安装器无法对应单一目录 */
export function resolveAppDir(options, env = process.env) {
  if (env.MONKEYAI_INSTALLER_APP_DIR) return { dir: env.MONKEYAI_INSTALLER_APP_DIR, source: 'MONKEYAI_INSTALLER_APP_DIR' }
  if (options['app-dir']) return { dir: options['app-dir'], source: 'APP_BUILD_DIR' }
  const archives = Object.keys(UNPACKED).filter(arch => options[arch])
  if (archives.length !== 1) return { dir: null, source: archives.length ? 'multiple architectures' : 'no architecture' }
  const [arch] = archives
  return { dir: join(dirname(options[arch]), UNPACKED[arch]), source: `${arch} archive` }
}

/** 从 asar 头里读出 package.json 的 version；格式不对（测试替身）时返回 null */
export function asarPackageVersion(file) {
  let fd
  try {
    fd = openSync(file, 'r')
    const prefix = Buffer.alloc(16)
    if (readSync(fd, prefix, 0, 16, 0) !== 16 || prefix.readUInt32LE(0) !== 4) return null
    const headerSize = prefix.readUInt32LE(4)
    const jsonSize = prefix.readUInt32LE(12)
    if (jsonSize > headerSize || jsonSize > 64 * 1024 * 1024) return null
    const json = Buffer.alloc(jsonSize)
    if (readSync(fd, json, 0, jsonSize, 16) !== jsonSize) return null
    const entry = JSON.parse(json.toString('utf8')).files?.['package.json']
    if (!entry || entry.unpacked || typeof entry.offset !== 'string' || !Number.isSafeInteger(entry.size)) return null
    const content = Buffer.alloc(entry.size)
    if (readSync(fd, content, 0, entry.size, 8 + headerSize + Number(entry.offset)) !== entry.size) return null
    const version = JSON.parse(content.toString('utf8')).version
    return typeof version === 'string' ? version : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** 期望的 exe 文件版本：有应用目录时读本次构建的 exe（含第四段），否则按版本号推前三段 */
function versionDefines(options, dir) {
  if (dir) {
    if (!options.exe) throw new Error('--exe is required to read the built executable version')
    const exe = join(dir, options.exe)
    if (!existsSync(exe)) throw new Error(`executable not found for the installer payload check: ${exe}`)
    const version = peFileVersion(readFileSync(exe))
    if (!version) throw new Error(`executable has no version resource: ${exe}`)
    return [
      `!define MONKEYAI_EXPECTED_VERSION "${version.parts.join('.')}"`,
      `!define MONKEYAI_EXPECTED_VERSION_MS ${signed(version.ms)}`,
      `!define MONKEYAI_EXPECTED_VERSION_LS ${signed(version.ls)}`,
      `!define MONKEYAI_EXPECTED_VERSION_LS_MASK ${signed(0xffffffff)}`,
    ]
  }
  const version = parseVersion(options.version)
  if (version.prerelease) return [`!define MONKEYAI_EXPECTED_VERSION "${options.version}"`, '!define MONKEYAI_SKIP_EXE_VERSION']
  return [
    `!define MONKEYAI_EXPECTED_VERSION "${version.major}.${version.minor}.${version.patch}"`,
    `!define MONKEYAI_EXPECTED_VERSION_MS ${signed(version.major * 0x10000 + version.minor)}`,
    `!define MONKEYAI_EXPECTED_VERSION_LS ${signed(version.patch * 0x10000)}`,
    // 第四段是构建号，可能随 CI 变化：只比较高 16 位
    `!define MONKEYAI_EXPECTED_VERSION_LS_MASK ${signed(0xffff0000)}`,
  ]
}

export function payloadDefines(options, env = process.env) {
  parseVersion(options.version)
  const { dir, source } = resolveAppDir(options, env)
  const lines = ['; 由 apps/desktop/scripts/installer-payload-defines.mjs 生成，编译完即删除']
  if (dir) {
    const asar = join(dir, 'resources', 'app.asar')
    // 单架构正式构建一定有这个目录；找不到就说明构建流程变了，宁可打包失败也不发一个不核对的安装器
    if (!existsSync(asar)) throw new Error(`app.asar not found for the installer payload check: ${asar} (from ${source})`)
    const packaged = asarPackageVersion(asar)
    // 输出目录里残留的旧应用目录会把错误的值写进安装器，装上就一定校验失败
    if (packaged !== null && packaged !== options.version) throw new Error(`stale app directory: ${asar} is ${packaged}, the installer is ${options.version}`)
    lines.push(...versionDefines(options, dir))
    const hash = createHash('sha256').update(readFileSync(asar)).digest('hex').toUpperCase()
    lines.push(`!define MONKEYAI_ASAR_SHA256 "${hash}"`)
    return { text: lines.join('\n') + '\n', summary: `exe ${lines[1].split('"')[1]}, app.asar ${hash} from ${source}` }
  }
  lines.push(...versionDefines(options, null), '!define MONKEYAI_PAYLOAD_UNKNOWN')
  return { text: lines.join('\n') + '\n', summary: `exe ${lines[1].split('"')[1]} from the version number, app.asar hash skipped (${source})` }
}

if (isMain(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (!options.out) throw new Error('--out is required')
    const { text, summary } = payloadDefines(options)
    writeFileSync(options.out, text)
    console.log(`[installer-payload] ${summary}`)
  } catch (error) {
    console.error(`[installer-payload] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
