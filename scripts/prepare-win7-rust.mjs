/**
 * [INPUT]: 依赖官方 Rust 归档清单、固定版本与已激活的 MSVC。
 * [OUTPUT]: 校验清单摘要并安装两个固定 Rust 工具链及 nightly rust-src。
 * [POS]: Windows 构建准备；不接受未锁定的 nightly 或第三方 SDK。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { digest, nativeMsvc, officeLock, rustVersion } from './rust-win7.mjs'
import { ripgrepLock } from './ripgrep-win7.mjs'

nativeMsvc()
const response = await fetch(officeLock.manifestUrl, { signal: AbortSignal.timeout(120_000) })
if (!response.ok || digest(Buffer.from(await response.arrayBuffer())) !== officeLock.manifestSha256) throw new Error('Official nightly manifest does not match the locked SHA256')
for (const channel of [ripgrepLock.rust, officeLock.channel]) {
  execFileSync('rustup', ['toolchain', 'install', channel, '--profile', 'minimal', '--no-self-update', ...(channel === officeLock.channel ? ['--component', 'rust-src'] : [])], { stdio: 'inherit' })
  rustVersion(channel, process.env)
}
console.log(`Win7 Rust prepared: ${ripgrepLock.rust}, ${officeLock.channel}; target execution remains pending`)
