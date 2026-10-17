/**
 * [INPUT]: 依赖官方 Rust 归档清单、rustup 与固定的 Rust/xwin 版本。
 * [OUTPUT]: 在独立缓存安装固定 Rust、Windows 标准库、nightly rust-src 与交叉构建用 xwin。
 * [POS]: Win7 原生/交叉构建准备；使用固定工具链与独立缓存，替换过期的 xwin。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { digest, nativeMsvc, officeLock, rustEnvironment, rustVersion } from './rust-win7.mjs'
import { ripgrepLock } from './ripgrep-win7.mjs'
import { msvcLock } from './msvc-win7.mjs'

if (process.platform === 'win32') nativeMsvc()
const cache = fileURLToPath(new URL('../.cache/win7-rustup', import.meta.url))
mkdirSync(cache, { recursive: true })
const manifest = join(cache, `channel-${officeLock.channel}.toml`)
if (!existsSync(manifest)) {
  const response = await fetch(officeLock.manifestUrl, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`Official nightly manifest download failed: ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (digest(data) !== officeLock.manifestSha256) throw new Error('Official nightly manifest does not match the locked SHA256')
  writeFileSync(manifest, data)
}
if (digest(readFileSync(manifest)) !== officeLock.manifestSha256) throw new Error('Cached nightly manifest does not match the locked SHA256')
for (const channel of [ripgrepLock.rust, officeLock.channel]) {
  const env = rustEnvironment(channel, cache, join(cache, 'target'))
  execFileSync('rustup', ['toolchain', 'install', channel, '--profile', 'minimal', '--no-self-update', ...(channel === officeLock.channel ? ['--component', 'rust-src'] : ['--target', ripgrepLock.target])], { env, stdio: 'inherit' })
  rustVersion(channel, env)
}
if (process.platform !== 'win32' && !process.env.MONKEYAI_WIN7_XWIN) {
  const tools = fileURLToPath(new URL('../.cache/win7-host-tools', import.meta.url))
  const xwin = join(tools, 'bin/xwin')
  if (!existsSync(xwin) || execFileSync(xwin, ['--version'], { encoding: 'utf8' }).trim() !== `xwin ${msvcLock.xwin}`) {
    const { RUSTUP_HOME, CARGO_HOME } = rustEnvironment(officeLock.channel, cache, cache)
    const env = { ...process.env, RUSTUP_HOME, CARGO_HOME, RUSTUP_TOOLCHAIN: officeLock.channel }
    delete env.RUSTFLAGS; delete env.CARGO_ENCODED_RUSTFLAGS
    execFileSync('cargo', ['install', 'xwin', '--version', msvcLock.xwin, '--locked', '--force', '--root', tools, '--target-dir', join(tools, 'target')], { env, stdio: 'inherit' })
  }
}
console.log(`Win7 Rust prepared: ${ripgrepLock.rust}, ${officeLock.channel}; target execution remains pending`)
