/**
 * [INPUT]: 依赖官方 Node Linux 归档锁、系统 tar 与目标资源目录。
 * [OUTPUT]: 提供 prepareNodeRuntime、nodeRuntimeProblems；核验 Node 和许可的摘要、架构及权限。
 * [POS]: Linux 图片与设计 worker 的运行时来源；开发和发行共用，不依赖用户 PATH。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { binaryMatchesTarget } from './package-native.mjs'
import { extractArchive, windowsBsdtar } from './tar-extract.mjs'
import { isMain } from './is-main.mjs'

export const nodeLock = JSON.parse(readFileSync(new URL('../build/toolchains/node-linux.lock.json', import.meta.url), 'utf8'))
const root = fileURLToPath(new URL('../', import.meta.url))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const assetFor = arch => {
  if (!Object.hasOwn(nodeLock.assets, arch)) throw new Error(`没有锁定的 Linux Node：${arch}`)
  return nodeLock.assets[arch]
}

export function nodeRuntimeProblems(directory, arch) {
  const asset = assetFor(arch), problems = []
  for (const [name, expected] of [['monkeyai-node', asset.binarySha256], ['monkeyai-node-LICENSE', nodeLock.licenseSha256]]) {
    const file = join(directory, name)
    if (!existsSync(file) || !statSync(file).isFile() || hash(file) !== expected) problems.push(`Linux Node 文件缺失或摘要不符：${name}`)
  }
  const binary = join(directory, 'monkeyai-node')
  if (!binaryMatchesTarget(binary, { os: 'linux', arch })) problems.push(`Linux Node 架构不符：${arch}`)
  if (process.platform !== 'win32' && existsSync(binary) && !(statSync(binary).mode & 0o111)) problems.push('Linux Node 缺少执行权限')
  return problems
}

export async function prepareNodeRuntime(project, arch, { cache = join(project, '.cache/node-runtime'), request = fetch } = {}) {
  const asset = assetFor(arch)
  const output = join(project, 'apps/desktop/resources/bin', `linux-${arch}`)
  if (!nodeRuntimeProblems(output, arch).length) return output
  mkdirSync(cache, { recursive: true })
  const staging = mkdtempSync(join(cache, 'prepare-'))
  const archive = join(cache, asset.archive)
  try {
    if (!existsSync(archive)) {
      const response = await request(new URL(asset.archive, nodeLock.baseUrl), { signal: AbortSignal.timeout(180_000) })
      if (!response.ok || !response.body) throw new Error(`Node 下载失败：HTTP ${response.status}`)
      const temporary = join(staging, asset.archive)
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }))
      if (hash(temporary) !== asset.sha256) throw new Error('Node 归档摘要不符')
      renameSync(temporary, archive)
    }
    if (hash(archive) !== asset.sha256) throw new Error(`Node 缓存摘要不符：${archive}`)
    const directory = asset.archive.replace(/\.tar\.xz$/, '')
    extractArchive(archive, staging, { gzip: false, command: process.platform === 'win32' ? windowsBsdtar() : 'tar', members: [directory + '/bin/node', directory + '/LICENSE'] })
    const prepared = join(staging, 'prepared')
    mkdirSync(prepared)
    copyFileSync(join(staging, directory, 'bin/node'), join(prepared, 'monkeyai-node'))
    chmodSync(join(prepared, 'monkeyai-node'), 0o755)
    copyFileSync(join(staging, directory, 'LICENSE'), join(prepared, 'monkeyai-node-LICENSE'))
    const problems = nodeRuntimeProblems(prepared, arch)
    if (problems.length) throw new Error(problems.join('\n'))
    mkdirSync(output, { recursive: true })
    // ---- 两个文件均校验通过后发布；不清空同目录的其他程序 ----
    for (const name of ['monkeyai-node-LICENSE', 'monkeyai-node']) renameSync(join(prepared, name), join(output, name))
    return output
  } finally { rmSync(staging, { recursive: true, force: true }) }
}

if (isMain(import.meta.url)) {
  const index = process.argv.indexOf('--arch')
  const arch = index < 0 ? process.arch : process.argv[index + 1]
  await prepareNodeRuntime(root, arch)
  process.stdout.write(`Linux Node ${nodeLock.version} (${arch}) 已校验\n`)
}
