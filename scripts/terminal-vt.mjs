/**
 * [INPUT]: 依赖固定 npm 归档、摘要、解析配置与两端滚动历史常量。
 * [OUTPUT]: 校验两端解析配置，或准备 Go runtime 内嵌的 xterm 内核和 Unicode 提供方。
 * [POS]: 跨实现解析内核的来源边界；check 不访问网络，不更新依赖版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { isMain } from './is-main.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const lockFile = join(root, 'build/toolchains/terminal-vt.lock.json')
const output = join(root, 'apps/runtime/internal/terminal/vt/assets')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const header = name => `// [INPUT]: 锁定的 ${name} 上游发布字节。\n// [OUTPUT]: 提供内嵌终端解析内核；由 scripts/terminal-vt.mjs 生成。\n// [POS]: 第三方发行资源，不手工修改。\n// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md\n`

export async function terminalVT({ check = false, installed = true } = {}) {
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'))
  const browser = readFileSync(join(root, 'packages/protocol/src/terminal.ts'), 'utf8')
  const runtime = readFileSync(join(root, 'apps/runtime/internal/terminal/vt/emulator.go'), 'utf8')
  if (browser.match(/TERMINAL_PROFILE = '([^']+)'/)?.[1] !== lock.profile || runtime.match(/Profile\s*=\s*"([^"]+)"/)?.[1] !== lock.profile) throw new Error('Terminal parser profiles differ')
  // 安装包探针写死 profile（它随 Win7 验收工具包分发，不能 import TS 常量），这里守住它与锁文件同步
  const smoke = readFileSync(join(root, 'scripts/fixtures/terminal-service-smoke.cjs'), 'utf8')
  if (smoke.match(/assert\.equal\(capability\.profile, '([^']+)'\)/)?.[1] !== lock.profile) throw new Error('Terminal smoke profile differs')
  if (!Number.isSafeInteger(lock.scrollback) || lock.scrollback < 0
    || Number(browser.match(/TERMINAL_SCROLLBACK = (\d+)/)?.[1]) !== lock.scrollback
    || Number(runtime.match(/Scrollback\s*=\s*(\d+)/)?.[1]) !== lock.scrollback) throw new Error('Terminal scrollback limits differ')
  const manifest = JSON.parse(readFileSync(join(root, 'apps/web/package.json'), 'utf8'))
  const requireWeb = createRequire(join(root, 'apps/web/package.json'))
  for (const [name, version] of Object.entries(lock.browser)) {
    if (manifest.dependencies[name] !== version) throw new Error(`Terminal browser dependency must be pinned: ${name}`)
    if (installed) {
      const path = requireWeb.resolve(name + '/package.json')
      if (JSON.parse(readFileSync(path, 'utf8')).version !== version) throw new Error(`Terminal browser version differs: ${name}`)
    }
  }
  mkdirSync(output, { recursive: true })
  for (const asset of lock.assets) {
    const target = join(output, asset.file)
    if (check) {
      if (hash(readFileSync(target)) !== asset.sha256) throw new Error(`Terminal asset checksum mismatch: ${asset.file}`)
      continue
    }
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`Terminal asset download failed: HTTP ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const [algorithm, expected] = asset.integrity.split('-')
    if (createHash(algorithm).update(bytes).digest('base64') !== expected) throw new Error(`Terminal archive checksum mismatch: ${asset.file}`)
    const directory = mkdtempSync(join(root, '.cache/terminal-vt-'))
    try {
      const archive = join(directory, 'source.tgz')
      writeFileSync(archive, bytes)
      const source = execFileSync('tar', ['-xOf', archive, asset.entry], { maxBuffer: 4 * 1024 * 1024 })
      if (hash(source) !== asset.sourceSha256) throw new Error(`Terminal source checksum mismatch: ${asset.file}`)
      const contents = Buffer.concat([Buffer.from(header(asset.package)), source])
      if (hash(contents) !== asset.sha256) throw new Error(`Terminal generated checksum mismatch: ${asset.file}`)
      writeFileSync(target, contents)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  }
  if (hash(readFileSync(join(output, 'LICENSE.xterm'))) !== lock.licenseSha256) throw new Error('Terminal license checksum mismatch')
  return { checked: true, profile: lock.profile, assets: lock.assets.length }
}

if (isMain(import.meta.url)) process.stdout.write(JSON.stringify(await terminalVT({ check: process.argv.includes('--check'), installed: !process.argv.includes('--source-only') })) + '\n')
