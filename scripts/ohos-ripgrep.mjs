/**
 * [INPUT]: 依赖 ohmyagent 子模块内嵌的 ripgrep 压缩资产与 asset_linux_arm64.go 里记录的 hash。
 * [OUTPUT]: 把 rg 解压到 apps/desktop/resources/bin/ohos-arm64/rg，并在解压后立即校验 hash。
 * [POS]: 鸿蒙随包二进制之一；rg 是 ohmyagent 预编译好嵌进二进制的静态 ELF，这里只解压不重新编译。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** ohmyagent 内嵌资产的目录与对应的 hash 常量文件 */
const ASSET = { gz: 'rg_linux_arm64.gz', goFile: 'asset_linux_arm64.go' }

export function ohosRipgrepPath(project) {
  return join(project, 'apps/desktop/resources/bin/ohos-arm64/rg')
}

/** 从 asset_linux_arm64.go 里读出 const executableHash */
export function expectedHash(project) {
  const file = join(project, 'vendor/ohmyagent/internal/ripgrep', ASSET.goFile)
  const match = /const executableHash = "([a-f0-9]{64})"/.exec(readFileSync(file, 'utf8'))
  if (!match) throw new Error(`${file} 里没有找到 executableHash，ohmyagent 的内嵌资产格式可能变了`)
  return match[1]
}

export function buildOhosRipgrep(project) {
  const source = join(project, 'vendor/ohmyagent/internal/ripgrep/assets', ASSET.gz)
  if (!existsSync(source)) throw new Error(`找不到 ${source}：ohmyagent 子模块未初始化（git submodule update --init）`)

  const out = ohosRipgrepPath(project)
  mkdirSync(dirname(out), { recursive: true })
  const binary = gunzipSync(readFileSync(source))
  const actual = createHash('sha256').update(binary).digest('hex')
  const expected = expectedHash(project)

  // hash 必须在写入前校验一次、写入后不需要再校验：
  // hvigor 打包会 strip libs/ 下的 ELF，产物 hash 必然变化，打包后再比就没有意义了。
  if (actual !== expected) {
    throw new Error(`rg 解压后的 hash 与 ohmyagent 内嵌记录不一致\n  期望 ${expected}\n  实际 ${actual}\n  说明子模块里的资产被替换过，ohmyagent 运行时会拒绝使用`)
  }

  writeFileSync(out, binary)
  chmodSync(out, 0o755)
  console.log(`rg ${(statSync(out).size / 1024 / 1024).toFixed(2)} MB，hash ${actual.slice(0, 16)}… → ${out}`)
  return out
}

if (isMain(import.meta.url)) buildOhosRipgrep(root)
