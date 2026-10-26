/**
 * [INPUT]: 依赖固定 Librazy Go 归档、兼容源码摘要、解包助手与 PE 导入检查。
 * [OUTPUT]: 准备隔离 SDK，生成并核验工具链来源，检查 Go 产物兼容性。
 * [POS]: Win7 Go SDK 的唯一准备入口；直接使用归档内的兼容实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { copyFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { inspectWin7Imports } from './win7-imports.mjs'
import { extractArchive, windowsBsdtar } from './tar-extract.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export const toolchainLock = JSON.parse(readFileSync(new URL('../build/toolchains/go-win7.lock.json', import.meta.url), 'utf8'))
export const sha256 = data => createHash('sha256').update(data).digest('hex')
const textHash = text => sha256(text.replaceAll('\r\n', '\n'))

export function inspectWin7Go(data, label) {
  const pe = inspectWin7Imports(data, label)
  if (pe.machine !== 0x8664 || [pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error(`${label} has an incompatible PE target`)
  const rootedDeletionUsed = data.includes(Buffer.from('os.(*Root).RemoveAll')) || data.includes(Buffer.from('os.rootRemoveAll'))
  const rootedDeletionLinked = ['os.rootRemoveAll', 'os.removeAllFrom', 'os/root_openat.go'].every(name => data.includes(Buffer.from(name)))
  if (rootedDeletionUsed && !rootedDeletionLinked) throw new Error(`${label} uses os.Root.RemoveAll without handle-relative deletion`)
  const openatUsed = data.includes(Buffer.from('internal/syscall/windows.Openat'))
  const openatFallbackLinked = data.includes(Buffer.from('internal/syscall/windows.openatFallback'))
  if (openatUsed && !openatFallbackLinked) throw new Error(`${label} uses Openat without the locked Win7 fallback`)
  return { machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, rootedDeletionUsed, rootedDeletionLinked, openatUsed, openatFallbackLinked, imports: pe.imports }
}

export async function fileHash(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** 归档摘要锁定完整 SDK；源码摘要另约束目录边界和旧系统回退。 */
export function verifyWin7GoSources(directory, sources = toolchainLock.sourceFiles) {
  for (const [file, expected] of Object.entries(sources)) {
    const source = readFileSync(join(directory, file), 'utf8').replaceAll('\r\n', '\n')
    if (textHash(source) !== expected) throw new Error(`Unexpected Win7 Go SDK source: ${file}`)
  }
}

export function win7GoProvenance(host) {
  const asset = Object.hasOwn(toolchainLock.assets, host) ? toolchainLock.assets[host] : undefined
  if (!asset) throw new Error(`No locked Win7 Go SDK for build host ${host}`)
  const { repository, version, release, revision, sourceFiles, target } = toolchainLock
  return { host, repository, version, release, revision, archiveSha256: asset.sha256, sourceFiles, target }
}

/** 组包必须使用同一仓库、发布提交、宿主归档和兼容源码。 */
export function verifyWin7GoProvenance(record, label) {
  if (!isDeepStrictEqual(record, win7GoProvenance(record?.host))) throw new Error(`${label} Go SDK provenance mismatch`)
}

async function archiveFor(asset, cache, localArchive) {
  const file = join(cache, `${asset.sha256}.${asset.format}`)
  if (existsSync(file)) {
    if (await fileHash(file) !== asset.sha256) throw new Error(`Cached Go SDK checksum mismatch: ${file}`)
    return file
  }
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    if (localArchive) await copyFile(localArchive, temporary)
    else {
      const response = await fetch(asset.url, { signal: AbortSignal.timeout(180_000) })
      if (!response.ok || !response.body) throw new Error(`Go SDK download failed: HTTP ${response.status}`)
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }))
    }
    if (await fileHash(temporary) !== asset.sha256) throw new Error('Downloaded Go SDK checksum mismatch')
    await rename(temporary, file)
    return file
  } finally { rmSync(temporary, { force: true }) }
}

export async function prepareWin7Go({ cache = join(root, '.cache/toolchains'), localArchive = process.env.MONKEYAI_GO_WIN7_ARCHIVE } = {}) {
  const host = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'x64' ? 'amd64' : process.arch}`
  const asset = toolchainLock.assets[host]
  if (!asset) throw new Error(`No locked Win7 Go SDK for build host ${host}`)
  mkdirSync(cache, { recursive: true })
  const archive = await archiveFor(asset, cache, localArchive)
  // 每轮构建从已核验归档准备一个临时 SDK，避免复用被改动的标准库源码。
  const staging = mkdtempSync(join(cache, 'go-win7-'))
  try {
    // Windows ZIP 交给 System32 bsdtar，其他宿主读取 tar.gz；归档参数均为相对路径。
    extractArchive(archive, staging, { command: process.platform === 'win32' ? windowsBsdtar() : 'tar', gzip: asset.format === 'tar.gz' })
    const suffix = process.platform === 'win32' ? '.exe' : ''
    const directory = join(staging, toolchainLock.directory)
    verifyWin7GoSources(directory)
    const go = join(directory, 'bin', 'go' + suffix)
    const env = { ...process.env, ...toolchainLock.target, GOROOT: directory }
    const version = execFileSync(go, ['version'], { env, encoding: 'utf8' }).trim()
    if (!version.startsWith(`go version go${toolchainLock.version} `)) throw new Error('Extracted Go SDK version does not match its lock')
    return {
      go, env, directory,
      provenance: win7GoProvenance(host),
      dispose: () => rmSync(staging, { recursive: true, force: true }),
    }
  } catch (error) { rmSync(staging, { recursive: true, force: true }); throw error }
}
