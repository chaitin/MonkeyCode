/**
 * [INPUT]: 依赖官方 Rust 归档清单、rustup 与固定的 Rust/xwin 版本。
 * [OUTPUT]: 在独立缓存安装固定 Rust、Windows 标准库、nightly rust-src 与交叉构建用 xwin；清单与依赖索引可走镜像。
 * [POS]: Win7 原生/交叉构建准备；使用固定工具链与独立缓存，替换过期的 xwin。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { join } from 'node:path'
import { digest, nativeMsvc, officeLock, rustEnvironment, rustVersion } from './rust-win7.mjs'
import { ripgrepLock } from './ripgrep-win7.mjs'
import { msvcLock } from './msvc-win7.mjs'

/**
 * nightly 清单的下载顺序：配了 RUSTUP_DIST_SERVER 就先走镜像，官方兜底。
 *
 * 锁里记的是 `https://static.rust-lang.org/dist/<date>/channel-rust-nightly.toml`，
 * 直接按锁里的地址取，在国内 runner 上就是一次跨境请求，`RUSTUP_DIST_SERVER` 对它无效
 * （rustup 自己认那个变量，这段是我们手写的 fetch）。上海交大镜像同步了
 * 同一个日期目录，内容与官方逐字节一致，所以摘要照样按锁里的 sha256 校验。
 */
export function nightlyManifestSources(lock = officeLock, environment = process.env) {
  const official = lock.manifestUrl
  const base = (environment.RUSTUP_DIST_SERVER || '').trim()
  if (!base) return [official]
  try {
    const url = new URL(official)
    // 保留镜像路径前缀，再拼接官方路径：`<mirror>/dist/<date>/channel-rust-nightly.toml`。
    const mirror = new URL(url.pathname.slice(1), base.endsWith('/') ? base : base + '/')
    return mirror.href === official ? [official] : [mirror.href, official]
  } catch {
    return [official]
  }
}

/**
 * crates 索引的镜像：优先用 workflow_dispatch 传入的 `CI_CARGO_REGISTRY`；
 * 没传时只在 `RUSTUP_DIST_SERVER` 指向上海交大镜像的情况下写南阳理工的稀疏索引。
 *
 * `cargo install xwin` 用的是本函数准备的独立 CARGO_HOME，工作流里写在 `$CARGO_HOME`
 * 下的镜像配置在这里读不到，所以要在这一步自己写。
 */
export function cargoMirrorConfig(environment = process.env) {
  const explicit = (environment.CI_CARGO_REGISTRY || '').trim()
  if (explicit) {
    return `[source.crates-io]\nreplace-with = "mirror"\n\n[source.mirror]\nregistry = "${explicit}"\n\n[registries.mirror]\nindex = "${explicit}"\n`
  }
  const base = (environment.RUSTUP_DIST_SERVER || '').trim()
  if (!base) return ''
  try {
    const root = new URL(base)
    if (root.href.replace(/\/$/, '') !== 'https://mirror.sjtu.edu.cn/rust-static') return ''
    return `[source.crates-io]\nreplace-with = "mirror"\n\n[source.mirror]\nregistry = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n\n[registries.mirror]\nindex = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n`
  } catch {
    return ''
  }
}

async function prepareManifest(cache, environment = process.env) {
  const manifest = join(cache, `channel-${officeLock.channel}.toml`)
  if (existsSync(manifest)) return manifest
  const failures = []
  for (const source of nightlyManifestSources(officeLock, environment)) {
    try {
      const response = await fetch(source, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = Buffer.from(await response.arrayBuffer())
      if (digest(data) !== officeLock.manifestSha256) throw new Error('摘要与锁不符')
      writeFileSync(manifest, data)
      return manifest
    } catch (error) {
      failures.push(`${source} → ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new Error(`Rust nightly 清单下载失败：\n${failures.join('\n')}`)
}

export async function prepareWin7Rust({ environment = process.env } = {}) {
  if (process.platform === 'win32') nativeMsvc()
  const cache = fileURLToPath(new URL('../.cache/win7-rustup', import.meta.url))
  mkdirSync(cache, { recursive: true })
  const manifest = await prepareManifest(cache, environment)
  if (digest(readFileSync(manifest)) !== officeLock.manifestSha256) throw new Error('Cached nightly manifest does not match the locked SHA256')
  for (const channel of [ripgrepLock.rust, officeLock.channel]) {
    const env = rustEnvironment(channel, cache, join(cache, 'target'), environment)
    execFileSync('rustup', ['toolchain', 'install', channel, '--profile', 'minimal', '--no-self-update', ...(channel === officeLock.channel ? ['--component', 'rust-src'] : ['--target', ripgrepLock.target])], { env, stdio: 'inherit' })
    rustVersion(channel, env)
  }
  if (process.platform !== 'win32' && !environment.MONKEYAI_WIN7_XWIN) {
    const tools = fileURLToPath(new URL('../.cache/win7-host-tools', import.meta.url))
    const xwin = join(tools, 'bin/xwin')
    if (!existsSync(xwin) || execFileSync(xwin, ['--version'], { encoding: 'utf8' }).trim() !== `xwin ${msvcLock.xwin}`) {
      const { RUSTUP_HOME, CARGO_HOME } = rustEnvironment(officeLock.channel, cache, cache, environment)
      const env = { ...environment, RUSTUP_HOME, CARGO_HOME, RUSTUP_TOOLCHAIN: officeLock.channel }
      delete env.RUSTFLAGS; delete env.CARGO_ENCODED_RUSTFLAGS
      // 独立 CARGO_HOME 自己写镜像；已有 replace-with 时不覆盖，尊重 runner 上的既有配置。
      const config = cargoMirrorConfig(environment)
      const configFile = CARGO_HOME && join(CARGO_HOME, 'config.toml')
      if (config && configFile && !(existsSync(configFile) && readFileSync(configFile, 'utf8').includes('replace-with'))) {
        mkdirSync(CARGO_HOME, { recursive: true })
        writeFileSync(configFile, config)
      }
      execFileSync('cargo', ['install', 'xwin', '--version', msvcLock.xwin, '--locked', '--force', '--root', tools, '--target-dir', join(tools, 'target')], { env, stdio: 'inherit' })
    }
  }
  console.log(`Win7 Rust prepared: ${ripgrepLock.rust}, ${officeLock.channel}; target execution remains pending`)
}

if (isMain(import.meta.url)) await prepareWin7Rust()
