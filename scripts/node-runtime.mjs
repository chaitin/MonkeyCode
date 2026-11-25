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

/**
 * Node 归档镜像的根地址，只由 MONKEYAI_NODE_DIST_MIRROR 指定。
 *
 * npm registry 不放二进制，`<registry>/-/binary/node/` 也只有 npmmirror 认，
 * 各家镜像的目录还各不相同，所以不复用 NPM_CONFIG_REGISTRY——那一个说的是包，
 * 不是 Node 发行包。值可以是 `https://mirror.example/nodejs/dist/`（补版本目录）
 * 或 `https://mirror.example/nodejs/dist/v24.22.0/`（直接用），两种都接受。
 */
export function nodeDistMirror(environment = process.env) {
  const configured = (environment.MONKEYAI_NODE_DIST_MIRROR || '').trim()
  if (!configured) return ''
  try {
    const url = new URL(configured)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return url.href.endsWith('/') ? url.href : url.href + '/'
  } catch {
    return ''
  }
}

/**
 * 下载顺序：配了镜像就先试镜像，失败或没配都回落到官网。
 * 两边是同一个归档，摘要照样按锁里的 sha256 校验，镜像换不来一致性也不能让步。
 */
export function nodeArchiveSources(asset, environment = process.env) {
  const mirror = nodeDistMirror(environment)
  // 镜像地址可能已经带版本目录，也可能只到 dist 层：带了的直接用，没带的补上。
  const candidates = mirror
    ? [mirror.endsWith(`v${nodeLock.version}/`) ? mirror + asset.archive : mirror + `v${nodeLock.version}/` + asset.archive]
    : []
  return [...candidates, nodeLock.baseUrl + asset.archive]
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

export async function prepareNodeRuntime(project, arch, { environment = process.env, cache = environment.MONKEYAI_NODE_ARCHIVE_CACHE || join(project, '.cache/node-runtime'), request = fetch } = {}) {
  const asset = assetFor(arch)
  const output = join(project, 'apps/desktop/resources/bin', `linux-${arch}`)
  if (!nodeRuntimeProblems(output, arch).length) return output
  mkdirSync(cache, { recursive: true })
  const staging = mkdtempSync(join(cache, 'prepare-'))
  let prepared
  const archive = join(cache, asset.archive)
  try {
    if (!existsSync(archive)) {
      // 逐级回落：配了镜像就先走镜像，镜像不通再走官网。
      // 每个来源都写到临时文件，摘要对得上才落进缓存目录。
      const temporary = join(staging, asset.archive)
      const failures = []
      for (const source of nodeArchiveSources(asset, environment)) {
        try {
          const response = await request(new URL(source), { signal: AbortSignal.timeout(180_000) })
          if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
          await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'w' }))
          if (hash(temporary) !== asset.sha256) throw new Error('归档摘要不符')
          renameSync(temporary, archive)
          failures.length = 0
          break
        } catch (error) {
          failures.push(`${source} → ${error instanceof Error ? error.message : String(error)}`)
          rmSync(temporary, { force: true })
        }
      }
      if (failures.length) throw new Error(`Node 下载失败：\n${failures.join('\n')}`)
    }
    if (hash(archive) !== asset.sha256) throw new Error(`Node 缓存摘要不符：${archive}`)
    const directory = asset.archive.replace(/\.tar\.xz$/, '')
    extractArchive(archive, staging, { gzip: false, command: process.platform === 'win32' ? windowsBsdtar() : 'tar', members: [directory + '/bin/node', directory + '/LICENSE'] })
    // 在产物所在的文件系统暂存，发布时的 rename 不会跨宿主机挂载点。
    mkdirSync(output, { recursive: true })
    prepared = mkdtempSync(join(output, '.prepare-'))
    copyFileSync(join(staging, directory, 'bin/node'), join(prepared, 'monkeyai-node'))
    chmodSync(join(prepared, 'monkeyai-node'), 0o755)
    copyFileSync(join(staging, directory, 'LICENSE'), join(prepared, 'monkeyai-node-LICENSE'))
    const problems = nodeRuntimeProblems(prepared, arch)
    if (problems.length) throw new Error(problems.join('\n'))
    // ---- 两个文件均校验通过后发布；不清空同目录的其他程序 ----
    for (const name of ['monkeyai-node-LICENSE', 'monkeyai-node']) renameSync(join(prepared, name), join(output, name))
    return output
  } finally {
    if (prepared) rmSync(prepared, { recursive: true, force: true })
    rmSync(staging, { recursive: true, force: true })
  }
}

if (isMain(import.meta.url)) {
  const index = process.argv.indexOf('--arch')
  const arch = index < 0 ? process.arch : process.argv[index + 1]
  await prepareNodeRuntime(root, arch)
  process.stdout.write(`Linux Node ${nodeLock.version} (${arch}) 已校验\n`)
}
