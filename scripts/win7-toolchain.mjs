/**
 * [INPUT]: 依赖固定 Go 归档、文件摘要、根目录删除补丁与 PE 导入检查。
 * [OUTPUT]: 准备隔离 Go SDK，提供来源记录和 Go 产物的统一兼容检查。
 * [POS]: 隔离 SDK 的准备入口；默认缓存位于当前 worktree。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { inspectWin7Imports } from './win7-imports.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export const toolchainLock = JSON.parse(readFileSync(new URL('../build/toolchains/go-win7.lock.json', import.meta.url), 'utf8'))
export const sha256 = data => createHash('sha256').update(data).digest('hex')
const textHash = text => sha256(text.replaceAll('\r\n', '\n'))

export function inspectWin7Go(data, label) {
  const pe = inspectWin7Imports(data, label)
  if (pe.machine !== 0x8664 || [pe.osVersion, pe.subsystemVersion].some(([major, minor]) => major > 6 || major === 6 && minor > 1)) throw new Error(`${label} has an incompatible PE target`)
  const rootedDeletionUsed = data.includes(Buffer.from('os.(*Root).RemoveAll')) || data.includes(Buffer.from('os.rootRemoveAll'))
  const rootedDeletionLinked = data.includes(Buffer.from('root_removeall_win7_windows.go'))
  if (rootedDeletionUsed && !rootedDeletionLinked) throw new Error(`${label} uses os.Root.RemoveAll without the locked Win7 fix`)
  return { machine: pe.machine, osVersion: pe.osVersion, subsystemVersion: pe.subsystemVersion, rootedDeletionUsed, rootedDeletionLinked, imports: pe.imports }
}

export async function fileHash(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** 普通 RemoveAll 保留兼容路径，os.Root 始终使用受约束的删除实现。 */
export function applyRootPatch(directory, lock = toolchainLock, patch = readFileSync(join(root, 'build/toolchains', lock.rootPatch.source), 'utf8')) {
  if (textHash(patch) !== lock.rootPatch.sha256) throw new Error('Go root patch checksum mismatch')
  const inputs = {}
  for (const [file, expected] of Object.entries(lock.rootPatch.inputs)) {
    const source = readFileSync(join(directory, file), 'utf8').replaceAll('\r\n', '\n')
    if (textHash(source) !== expected) throw new Error(`Unexpected Go source before root patch: ${file}`)
    inputs[file] = source
  }
  const at = inputs['src/os/removeall_at.go'], noat = inputs['src/os/removeall_noat.go']
  const header = at.slice(0, at.indexOf('//go:build'))
  const marker = noat.indexOf('\nfunc rootRemoveAll(')
  if (marker < 0 || !at.includes('func removeAllFrom(')) throw new Error('Go root patch source layout changed')
  const outputs = {
    'src/os/removeall_noat.go': noat.slice(0, marker).trimEnd() + '\n',
    'src/os/root_removeall_win7_windows.go': header + '//go:build windows\n\npackage os\n\nimport (\n\t"io"\n\t"syscall"\n)\n\n' + at.slice(at.indexOf('func removeAllFrom(')),
    'src/os/root_removeall_noat_compat.go': header + '//go:build (js && wasm) || plan9\n\npackage os\n\nimport "syscall"\n\n' + noat.slice(marker + 1),
  }
  for (const [file, contents] of Object.entries(outputs)) {
    if (textHash(contents) !== lock.rootPatch.outputs[file]) throw new Error(`Unexpected generated Go root patch: ${file}`)
  }
  for (const [file, contents] of Object.entries(outputs)) writeFileSync(join(directory, file), contents)
}

async function archiveFor(asset, cache, localArchive) {
  const file = join(cache, asset.sha256 + '.zip')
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
    if (process.platform === 'darwin') execFileSync('/usr/bin/ditto', ['-x', '-k', archive, staging], { stdio: 'inherit' })
    else if (process.platform === 'win32') {
      const script = "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:MONKEYAI_GO_ARCHIVE -DestinationPath $env:MONKEYAI_GO_STAGING -Force"
      execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'inherit', env: { ...process.env, MONKEYAI_GO_ARCHIVE: archive, MONKEYAI_GO_STAGING: staging } })
    } else execFileSync('unzip', ['-q', archive, '-d', staging], { stdio: 'inherit' })
    const suffix = process.platform === 'win32' ? '.exe' : ''
    const directory = existsSync(join(staging, 'bin', 'go' + suffix)) ? staging : join(staging, 'go')
    applyRootPatch(directory)
    const go = join(directory, 'bin', 'go' + suffix)
    const env = { ...process.env, ...toolchainLock.target, GOROOT: directory }
    const version = execFileSync(go, ['version'], { env, encoding: 'utf8' }).trim()
    if (!version.startsWith(`go version go${toolchainLock.version} `)) throw new Error('Extracted Go SDK version does not match its lock')
    return {
      go, env, directory,
      provenance: { host, version: toolchainLock.version, archiveSha256: asset.sha256, rootPatchSha256: toolchainLock.rootPatch.sha256, patchedFiles: toolchainLock.rootPatch.outputs, target: toolchainLock.target },
      dispose: () => rmSync(staging, { recursive: true, force: true }),
    }
  } catch (error) { rmSync(staging, { recursive: true, force: true }); throw error }
}
