/**
 * [INPUT]: 依赖固定版本的 aliyun CLI 发行包、平台信息、下载目录与校验清单。
 * [OUTPUT]: 提供资产名/校验和推导与安装入口：下载 pinned 版本、校验 sha256、解出可执行文件到持久缓存目录。
 * [POS]: OSS 上传的工具准备；把 CLI 装进 runner 上可持久化的缓存目录，避免每次 job 重新下载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'

// 固定版本：CLI 的 OSS 参数在不同版本间变过，跟着 latest 走会让上传参数悄悄失配。
export const CLI_VERSION = '3.5.1'

/** 各平台对应的发行资产名；sha256 从同版本的 SHASUMS256.txt 取 */
export function cliAsset(platform, arch) {
  if (platform === 'linux') return `aliyun-cli-linux-${CLI_VERSION}-${arch === 'arm64' ? 'arm64' : 'amd64'}.tgz`
  if (platform === 'darwin') return `aliyun-cli-macosx-${CLI_VERSION}-${arch === 'arm64' ? 'arm64' : 'amd64'}.tgz`
  if (platform === 'win32') return `aliyun-cli-windows-${CLI_VERSION}-amd64.zip`
  throw new Error(`不支持的平台：${platform}（只支持 linux、darwin、win32）`)
}

export const cliExecutable = platform => (platform === 'win32' ? 'aliyun.exe' : 'aliyun')

export function releaseBase(version = CLI_VERSION) {
  return `https://github.com/aliyun/aliyun-cli/releases/download/v${version}`
}

/** 从 SHASUMS256.txt 里取指定资产的 sha256；取不到就报错，绝不跳过校验 */
export function expectedChecksum(shasums, asset) {
  const line = shasums.split('\n').map(row => row.trim()).find(row => row.endsWith(`  ${asset}`))
  if (!line) throw new Error(`校验清单里没有 ${asset}`)
  const [hash] = line.split(/\s+/)
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`校验清单里的哈希不合法：${line}`)
  return hash
}

export async function download(url, file, fetcher = (input, init) => fetch(input, init)) {
  const response = await fetcher(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`下载失败 ${url}：HTTP ${response.status}`)
  if (!response.body) throw new Error(`下载失败 ${url}：响应没有内容`)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file))
}

export function extract(archive, directory, platform, run = (command, args) => spawnSync(command, args, { stdio: 'inherit' })) {
  // Windows 的发行包是 zip，其余平台是 tgz；两者都只含一个可执行文件，解到根目录即可。
  const result = platform === 'win32'
    ? run('tar', ['-xf', archive, '-C', directory])
    : run('tar', ['-xzf', archive, '-C', directory])
  if (result.status !== 0) throw new Error(`解压失败：${archive}`)
}

/**
 * 安装 pinned CLI 到 installDirectory（runner 上可持久化的缓存目录）。
 * 已经装好同一版本就直接复用，省掉每次 job 的下载与校验开销。
 */
export async function installCli({
  platform = process.platform,
  arch = process.arch,
  installDirectory,
  fetcher,
  run,
  log = console.log,
  verify = true,
} = {}) {
  const executable = join(installDirectory, cliExecutable(platform))
  const versionFile = join(installDirectory, 'VERSION')
  if (existsSync(executable) && existsSync(versionFile) && readFileSync(versionFile, 'utf8').trim() === CLI_VERSION) {
    log(`[aliyun-cli] 复用已安装的 v${CLI_VERSION}：${executable}`)
    return executable
  }
  mkdirSync(installDirectory, { recursive: true })
  const asset = cliAsset(platform, arch)
  const archive = join(installDirectory, asset)
  const base = releaseBase()
  try {
    log(`[aliyun-cli] 下载 v${CLI_VERSION}：${asset}`)
    await download(`${base}/${asset}`, archive, fetcher)
    if (verify) {
      const shasumsFile = join(installDirectory, 'SHASUMS256.txt')
      await download(`${base}/SHASUMS256.txt`, shasumsFile, fetcher)
      const expected = expectedChecksum(readFileSync(shasumsFile, 'utf8'), asset)
      const actual = createHash('sha256').update(readFileSync(archive)).digest('hex')
      if (expected !== actual) throw new Error(`${asset} 校验失败：期望 ${expected}，实际 ${actual}`)
      rmSync(shasumsFile, { force: true })
      log(`[aliyun-cli] sha256 校验通过：${asset}`)
    }
    extract(archive, installDirectory, platform, run)
    if (platform !== 'win32') chmodSync(executable, 0o755)
    writeFileSync(versionFile, `${CLI_VERSION}\n`)
    log(`[aliyun-cli] 安装完成：${executable}`)
    return executable
  } finally {
    rmSync(archive, { force: true })
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { dir: { type: 'string' } } })
  const directory = values.dir ?? process.env.ARTIFACT_OSS_CLI_DIR
  if (!directory) {
    console.error('[aliyun-cli] 请用 --dir 指定安装目录，或设置 ARTIFACT_OSS_CLI_DIR')
    process.exitCode = 1
  } else {
    try {
      await installCli({ installDirectory: directory })
    } catch (error) {
      console.error(`[aliyun-cli] ${error.message}`)
      process.exitCode = 1
    }
  }
}
