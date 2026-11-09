/**
 * [INPUT]: 依赖 WinPTY 锁文件（二进制取自锁定的 node-pty npm 归档）、PE 解析与隔离缓存。
 * [OUTPUT]: 准备 runtime 专用 WinPTY 资源；校验二进制摘要、Win7 PE 目标与许可。
 * [POS]: Win7 原生资源边界；runtime 目录只含 DLL、agent 和许可，不含 Node 绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, copyFileSync, lstatSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { peUnsignedPayload } from './pe-file.mjs'
import { WINPTY_RUNTIME_FILES } from './package-manifest.mjs'
import { extractArchive } from './tar-extract.mjs'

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
    result[name] = { sha256, sourceSha256: expected, bytes: data.length, machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, imports: pe.imports }
  }
  return result
}

export function inspectRuntimeWinpty(directory, options) {
  const names = readdirSync(directory).sort()
  if (JSON.stringify(names) !== JSON.stringify([...WINPTY_RUNTIME_FILES].sort())) throw new Error('Runtime WinPTY directory must contain only its DLL, agent and license')
  const license = join(directory, 'LICENSE')
  if (!lstatSync(license).isFile() || lstatSync(license).isSymbolicLink() || digest(readFileSync(license)) !== nativeLock.licenseSha256) throw new Error('WinPTY license checksum mismatch')
  return inspectNative(directory, WINPTY_RUNTIME_FILES.filter(name => name !== 'LICENSE'), options)
}

/**
 * 国内 runner 直连 registry.npmjs.org 会超时（120 s 也不够）。有 npm 镜像时只换 origin：
 * 路径与官方一致，integrity 仍然按锁文件里的 sha512 校验，镜像给错文件会直接失败。
 *
 * 不能写成 `new URL(source.pathname, base)`：以 / 开头的 pathname 会替换掉 base 的整个路径，
 * 带前缀的镜像（华为云 `.../repository/npm/`、腾讯云 `.../npm/`）会丢掉前缀，请求落到站点首页，
 * 拿到 200 + HTML 而不是 tarball。这里按字符串拼接，保留 base 的路径前缀。
 */
export function nativeTarballUrl(environment = process.env) {
  const registry = (environment.NPM_CONFIG_REGISTRY || environment.npm_config_registry || '').trim()
  if (!registry) return nativeLock.tarball
  try {
    const source = new URL(nativeLock.tarball)
    const base = new URL(registry.endsWith('/') ? registry : registry + '/')
    return new URL(base.href + source.pathname.replace(/^\//, '') + source.search).href
  } catch {
    return nativeLock.tarball
  }
}

async function nativeArchive(cache) {
  mkdirSync(cache, { recursive: true })
  const archive = join(cache, 'node-pty-1.1.0.tgz')
  const [algorithm, expected] = nativeLock.integrity.split('-')
  if (!existsSync(archive)) {
    const temporary = archive + '.' + randomUUID() + '.tmp'
    try {
      const response = await fetch(nativeTarballUrl(), { signal: AbortSignal.timeout(120_000) })
      if (!response.ok || !response.body) throw new Error(`Native source download failed: HTTP ${response.status}`)
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }))
      if (digest(readFileSync(temporary), algorithm, 'base64') !== expected) throw new Error('Native package integrity mismatch')
      await rename(temporary, archive)
    } finally { rmSync(temporary, { force: true }) }
  }
  if (digest(readFileSync(archive), algorithm, 'base64') !== expected) throw new Error('Cached native package integrity mismatch')
  return archive
}

export async function prepareRuntimeWinpty({ cache = join(root, '.cache/native-win7'), output = join(root, '.cache/winpty-runtime') } = {}) {
  const archive = await nativeArchive(cache)
  const temporary = mkdtempSync(join(cache, 'runtime-'))
  try {
    const binaries = WINPTY_RUNTIME_FILES.filter(name => name !== 'LICENSE')
    extractArchive(archive, temporary, { members: [...binaries.map(name => 'package/prebuilds/win32-x64/' + name), 'package/deps/winpty/LICENSE'] })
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
  const result = await prepareRuntimeWinpty()
  console.log(`Prepared locked WinPTY files: ${Object.keys(result.files).join(', ')}`)
}
