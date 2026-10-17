/**
 * [INPUT]: 依赖微软官方清单与安装包锁、xwin、LLVM 和固定 Rust 工具链。
 * [OUTPUT]: 准备独立 SDK 缓存，锁文件变化时重新解包，提供交叉编译环境与来源记录。
 * [POS]: Win7 Rust 的非 Windows 构建边界；不读取旧 cargo-xwin SDK 归档。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toolEnvironment } from './office-preview-server.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const lockBytes = readFileSync(new URL('../build/toolchains/msvc-win7.lock.json', import.meta.url))
const sha256 = data => createHash('sha256').update(data).digest('hex')
export const msvcLock = JSON.parse(lockBytes)
export const msvcLockSha256 = sha256(lockBytes)

/** 清单的历史 size/sha256 字段与实际 vsman 不一致；锁定官方 HTTPS 响应的实际摘要。 */
function downloadLocked(input, file) {
  if (existsSync(file)) {
    if (sha256(readFileSync(file)) !== input.sha256) throw new Error(`Win7 SDK cache checksum mismatch: ${file}`)
    return
  }
  const url = new URL(input.url)
  if (url.protocol !== 'https:' || !['download.visualstudio.microsoft.com', 'download.microsoft.com'].includes(url.hostname)) throw new Error(`Unexpected Microsoft SDK source: ${input.url}`)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = file + '.tmp'
  try {
    execFileSync('curl', ['--fail', '--location', '--proto', '=https', '--proto-redir', '=https', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '15', '--max-time', '180', input.url, '-o', temporary], { stdio: 'inherit' })
    if (sha256(readFileSync(temporary)) !== input.sha256) throw new Error(`Microsoft SDK download checksum mismatch: ${input.url}`)
    renameSync(temporary, file)
  } finally { rmSync(temporary, { force: true }) }
}

export function sdkTreeHash(directory) {
  const hash = createHash('sha256')
  function walk(path) {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const file = join(path, entry.name)
      hash.update(relative(directory, file).replaceAll('\\', '/') + '\0')
      if (entry.isDirectory()) walk(file)
      else if (entry.isSymbolicLink()) {
        const target = relative(realpathSync(directory), realpathSync(file))
        if (isAbsolute(target) || target === '..' || target.startsWith('..' + sep)) throw new Error(`SDK symlink escapes its directory: ${file}`)
        hash.update('link\0' + readlinkSync(file))
      }
      else if (entry.isFile()) hash.update(readFileSync(file))
      else throw new Error(`Unsupported SDK file: ${file}`)
      hash.update('\0')
    }
  }
  walk(directory)
  return hash.digest('hex')
}

export function inspectCrossMsvc(record) {
  if (record?.kind !== 'llvm-msvc-cross' || record.sdkLockSha256 !== msvcLockSha256
    || record.sdkVersion !== msvcLock.sdk || record.crtVersion !== msvcLock.crt
    || record.manifestSha256 !== msvcLock.manifest.sha256 || record.xwinVersion !== msvcLock.xwin
    || ![record.sdkTreeSha256, record.clangSha256, record.linkerSha256, record.manifestToolSha256].every(value => /^[a-f0-9]{64}$/.test(value))) throw new Error('Win7 cross SDK provenance does not match the lock')
  return record
}

export function verifySdkCache(cache, lock = msvcLock) {
  for (const [input, file] of [[lock.channel, 'channel.json'], [lock.manifest, join('dl', lock.manifest.cacheFile)], ...lock.payloads.map(payload => [payload, join('dl', payload.file)])]) {
    if (sha256(readFileSync(join(cache, file))) !== input.sha256) throw new Error(`Win7 SDK cache checksum mismatch: ${file}`)
  }
  const manifest = JSON.parse(readFileSync(join(cache, 'dl', lock.manifest.cacheFile)))
  const official = new Map(manifest.packages.flatMap(item => (item.payloads ?? []).map(payload => [payload.url, payload.sha256.toLowerCase()])))
  if (lock.payloads.some(payload => official.get(payload.url) !== payload.sha256)) throw new Error('SDK payload is absent from the official Microsoft manifest')
}

export function prepareCrossSdk(environment = process.env) {
  const cache = join(project, '.cache/win7-ms-sdk'), sdk = join(cache, 'splat'), stamp = join(cache, 'sdk-build.json')
  downloadLocked(msvcLock.channel, join(cache, 'channel.json'))
  downloadLocked(msvcLock.manifest, join(cache, 'dl', msvcLock.manifest.cacheFile))
  for (const payload of msvcLock.payloads) downloadLocked(payload, join(cache, 'dl', payload.file))
  // 安装包摘要必须同时存在于固定的微软清单中，不能仅信任本地缓存记录。
  verifySdkCache(cache)
  if (existsSync(stamp)) {
    const record = JSON.parse(readFileSync(stamp))
    if (record.lockSha256 === msvcLockSha256) {
      if (record.treeSha256 !== sdkTreeHash(sdk)) throw new Error('Win7 SDK cache changed; remove .cache/win7-ms-sdk/splat and sdk-build.json, then rebuild')
      return { sdk, treeSha256: record.treeSha256 }
    }
  }
  const localXwin = join(project, '.cache/win7-host-tools/bin/xwin')
  const xwin = environment.MONKEYAI_WIN7_XWIN || (existsSync(localXwin) ? localXwin : 'xwin')
  const version = execFileSync(xwin, ['--version'], { env: environment, encoding: 'utf8' }).trim()
  if (version !== `xwin ${msvcLock.xwin}`) throw new Error(`Expected xwin ${msvcLock.xwin}, got ${version}`)
  // 没有记录的解包目录不能作为输入；只从刚校验的安装包重新解出。
  rmSync(sdk, { recursive: true, force: true })
  rmSync(join(cache, 'unpack'), { recursive: true, force: true })
  execFileSync(xwin, ['--accept-license', '--manifest', join(cache, 'channel.json'), '--cache-dir', cache, '--sdk-version', msvcLock.sdk, '--crt-version', msvcLock.crt, 'splat', '--output', sdk], { env: environment, stdio: 'inherit' })
  const treeSha256 = sdkTreeHash(sdk)
  writeFileSync(stamp, JSON.stringify({ lockSha256: msvcLockSha256, treeSha256 }, null, 2) + '\n')
  rmSync(join(cache, 'unpack'), { recursive: true, force: true })
  return { sdk, treeSha256 }
}

function findTool(name, environment) {
  const file = (environment.PATH ?? '').split(delimiter).map(directory => join(directory, name)).find(existsSync)
  if (!file) throw new Error(`Win7 cross compiler requires ${name}; install LLVM or set MONKEYAI_WIN7_LLVM_BIN`)
  if (name === 'clang-cl') execFileSync(file, ['--version'], { env: environment, stdio: 'pipe' })
  return file
}

export function crossMsvc(channel, environment) {
  let env = toolEnvironment(environment)
  if (env.MONKEYAI_WIN7_LLVM_BIN) env.PATH = env.MONKEYAI_WIN7_LLVM_BIN + delimiter + env.PATH
  const clang = findTool('clang-cl', env), archiver = findTool('llvm-lib', env)
  const manifestTool = findTool('llvm-mt', env), resourceTool = findTool('llvm-rc', env)
  const aliases = join(project, '.cache/win7-ms-sdk/bin')
  mkdirSync(aliases, { recursive: true })
  for (const [name, tool] of [['mt.exe', manifestTool], ['rc.exe', resourceTool]]) {
    const file = join(aliases, name)
    rmSync(file, { force: true }); symlinkSync(tool, file)
  }
  env.PATH = aliases + delimiter + env.PATH
  const version = execFileSync('rustc', ['--version', '--verbose'], { env, encoding: 'utf8' })
  const host = version.match(/^host: (.+)$/m)?.[1]
  const sysroot = execFileSync('rustc', ['--print', 'sysroot'], { env, encoding: 'utf8' }).trim()
  const linker = join(sysroot, 'lib/rustlib', host, 'bin/rust-lld')
  if (!existsSync(linker)) throw new Error(`Missing linker for Rust ${channel}: ${linker}`)
  const { sdk, treeSha256 } = prepareCrossSdk(env)
  const includes = ['crt/include', 'sdk/include/ucrt', 'sdk/include/shared', 'sdk/include/um', 'sdk/include/winrt']
  // 旧版 cc crate 按空白拆分 CFLAGS；INCLUDE 可保留 SDK 路径中的空格。
  env.INCLUDE = includes.map(path => join(sdk, path)).join(';')
  env.CFLAGS += ' --target=x86_64-pc-windows-msvc'
  env.CXXFLAGS = env.CFLAGS
  env.CARGO_ENCODED_RUSTFLAGS += '\x1f' + ['crt/lib/x86_64', 'sdk/lib/ucrt/x86_64', 'sdk/lib/um/x86_64'].map(path => '-Lnative=' + join(sdk, path)).join('\x1f')
  for (const target of ['x86_64_pc_windows_msvc', 'x86_64_win7_windows_msvc']) {
    env[`CC_${target}`] = clang
    env[`CXX_${target}`] = clang
    env[`AR_${target}`] = archiver
    env[`CARGO_TARGET_${target.toUpperCase()}_LINKER`] = linker
  }
  const record = { kind: 'llvm-msvc-cross', host, sdkVersion: msvcLock.sdk, crtVersion: msvcLock.crt, sdkLockSha256: msvcLockSha256, manifestSha256: msvcLock.manifest.sha256, sdkTreeSha256: treeSha256, xwinVersion: msvcLock.xwin, clangSha256: sha256(readFileSync(clang)), linkerSha256: sha256(readFileSync(linker)), manifestToolSha256: sha256(readFileSync(manifestTool)) }
  return { env, record: inspectCrossMsvc(record) }
}
