/**
 * [INPUT]: 依赖 node-pty 锁文件、PE 解析与隔离缓存。
 * [OUTPUT]: 准备旧 Node 绑定或 runtime 专用 WinPTY 资源；校验二进制与许可。
 * [POS]: Win7 原生资源边界；runtime 目录只含 DLL、agent 和许可，不含 N-API。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, copyFileSync, writeFileSync, lstatSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { peUnsignedPayload } from './pe-file.mjs'
import { WINPTY_RUNTIME_FILES } from './package-manifest.mjs'

import { inspectWin7Imports } from './win7-imports.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export const nativeLock = JSON.parse(readFileSync(new URL('../build/toolchains/node-pty-win7.lock.json', import.meta.url), 'utf8'))
export { WINPTY_RUNTIME_FILES }
const digest = (data, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(data).digest(encoding)

function inspectNative(directory, names, { allowSigned = false } = {}) {
  const result = {}
  for (const name of names) {
    const expected = nativeLock.files[name]
    const file = join(directory, name)
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw new Error(`Invalid native file: ${name}`)
    const data = readFileSync(file)
    const sha256 = digest(data)
    if (sha256 !== expected && !(allowSigned && digest(peUnsignedPayload(data)) === nativeLock.unsignedPayloadSha256[name])) throw new Error(`Win7 native checksum mismatch: ${name}`)
    const pe = inspectWin7Imports(data, name)
    if (pe.machine !== 0x8664 || [pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error(`Invalid Win7 PE target: ${name}`)
    if (name === 'pty.node' && pe.napi !== 8) throw new Error('Win7 PTY must use N-API 8')
    result[name] = { sha256, sourceSha256: expected, bytes: data.length, machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, napi: pe.napi, imports: pe.imports }
  }
  return result
}

export function inspectWin7Native(directory, options) { return inspectNative(directory, Object.keys(nativeLock.files), options) }

export function inspectRuntimeWinpty(directory, options) {
  const names = readdirSync(directory).sort()
  if (JSON.stringify(names) !== JSON.stringify([...WINPTY_RUNTIME_FILES].sort())) throw new Error('Runtime WinPTY directory must contain only its DLL, agent and license')
  const license = join(directory, 'LICENSE')
  if (!lstatSync(license).isFile() || lstatSync(license).isSymbolicLink() || digest(readFileSync(license)) !== nativeLock.licenseSha256) throw new Error('WinPTY license checksum mismatch')
  return inspectNative(directory, WINPTY_RUNTIME_FILES.filter(name => name !== 'LICENSE'), options)
}

async function nativeArchive(cache) {
  mkdirSync(cache, { recursive: true })
  const archive = join(cache, 'node-pty-1.1.0.tgz')
  const [algorithm, expected] = nativeLock.integrity.split('-')
  if (!existsSync(archive)) {
    const temporary = archive + '.' + randomUUID() + '.tmp'
    try {
      const response = await fetch(nativeLock.tarball, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok || !response.body) throw new Error(`Native source download failed: HTTP ${response.status}`)
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }))
      if (digest(readFileSync(temporary), algorithm, 'base64') !== expected) throw new Error('Native package integrity mismatch')
      await rename(temporary, archive)
    } finally { rmSync(temporary, { force: true }) }
  }
  if (digest(readFileSync(archive), algorithm, 'base64') !== expected) throw new Error('Cached native package integrity mismatch')
  return archive
}

export async function prepareWin7Native({ cache = join(root, '.cache/native-win7'), output = join(root, 'apps/desktop-win7/resources/native/win-x64') } = {}) {
  const archive = await nativeArchive(cache)
  const temporary = mkdtempSync(join(cache, 'extract-'))
  try {
    execFileSync('tar', ['-xzf', archive, '-C', temporary, ...Object.keys(nativeLock.files).map(name => 'package/prebuilds/win32-x64/' + name), 'package/deps/winpty/LICENSE'], { stdio: 'inherit' })
    const directory = join(temporary, 'package/prebuilds/win32-x64')
    const files = inspectWin7Native(directory)
    mkdirSync(output, { recursive: true })
    for (const name of Object.keys(files)) copyFileSync(join(directory, name), join(output, name))
    const record = { schema: 1, source: 'npm-prebuild', package: nativeLock.package, version: nativeLock.version, integrity: nativeLock.integrity, target: nativeLock.target, files, runtimeVerification: 'pending on Windows 7 SP1 x64' }
    const records = join(root, 'apps/desktop-win7/resources/build')
    mkdirSync(records, { recursive: true })
    const licenses = join(root, 'apps/desktop-win7/resources/licenses/winpty')
    mkdirSync(licenses, { recursive: true })
    copyFileSync(join(temporary, 'package/deps/winpty/LICENSE'), join(licenses, 'LICENSE'))
    writeFileSync(join(records, 'native-build.json'), JSON.stringify(record, null, 2) + '\n')
    return record
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}

export async function prepareRuntimeWinpty({ cache = join(root, '.cache/native-win7'), output = join(root, '.cache/winpty-runtime') } = {}) {
  const archive = await nativeArchive(cache)
  const temporary = mkdtempSync(join(cache, 'runtime-'))
  try {
    const binaries = WINPTY_RUNTIME_FILES.filter(name => name !== 'LICENSE')
    execFileSync('tar', ['-xzf', archive, '-C', temporary, ...binaries.map(name => 'package/prebuilds/win32-x64/' + name), 'package/deps/winpty/LICENSE'], { stdio: 'inherit' })
    const directory = join(temporary, 'package/prebuilds/win32-x64')
    copyFileSync(join(temporary, 'package/deps/winpty/LICENSE'), join(directory, 'LICENSE'))
    const files = inspectRuntimeWinpty(directory)
    mkdirSync(output, { recursive: true })
    if (lstatSync(output).isSymbolicLink()) throw new Error('Runtime WinPTY output must be a real directory')
    if (readdirSync(output).some(name => !WINPTY_RUNTIME_FILES.includes(name))) throw new Error('Runtime WinPTY output contains unrelated files')
    for (const name of WINPTY_RUNTIME_FILES) {
      const destination = join(output, name)
      let existing
      try { existing = lstatSync(destination) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('Runtime WinPTY destination must be a regular file')
      copyFileSync(join(directory, name), destination)
    }
    inspectRuntimeWinpty(output)
    return { schema: 1, backend: 'winpty', arch: 'x64', source: { package: nativeLock.package, version: nativeLock.version, integrity: nativeLock.integrity, licenseSha256: nativeLock.licenseSha256 }, files }
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = process.argv.includes('--runtime') ? await prepareRuntimeWinpty() : await prepareWin7Native()
  console.log(`Prepared locked WinPTY files: ${Object.keys(result.files).join(', ')}`)
}
