/**
 * [INPUT]: 依赖 node-pty 锁文件、PE 解析与隔离缓存。
 * [OUTPUT]: 校验并准备三个锁定的 WinPTY 文件，使用隔离输出。
 * [POS]: Win7 原生依赖边界；不改写工作区 node_modules。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, copyFileSync, writeFileSync, lstatSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { peUnsignedPayload } from './pe-file.mjs'

import { inspectWin7Imports } from './win7-imports.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export const nativeLock = JSON.parse(readFileSync(new URL('../build/toolchains/node-pty-win7.lock.json', import.meta.url), 'utf8'))
const digest = (data, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(data).digest(encoding)

export function inspectWin7Native(directory, { allowSigned = false } = {}) {
  const result = {}
  for (const [name, expected] of Object.entries(nativeLock.files)) {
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

export async function prepareWin7Native({ cache = join(root, '.cache/native-win7'), output = join(root, 'apps/desktop-win7/resources/native/win-x64') } = {}) {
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await prepareWin7Native()
  console.log(`Prepared locked WinPTY files: ${Object.keys(result.files).join(', ')}; N-API 8 verified statically`)
}
