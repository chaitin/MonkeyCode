/**
 * [INPUT]: 依赖 Electron、esbuild 和内置浏览器自动化夹具。
 * [OUTPUT]: 使用临时 profile 运行真实内置浏览器页面操作验收。
 * [POS]: 手动浏览器冒烟入口，不触碰用户浏览器或外部网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-embedded-browser-'))
try {
  const entry = join(directory, 'main.cjs')
  const fixture = process.argv.includes('--focus') ? 'browser-focus.ts' : 'browser-embedded.ts'
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/' + fixture, import.meta.url))], outfile: entry, platform: 'node', format: 'cjs', bundle: true, external: ['electron'] })
  const child = spawn(electronBinary(), [entry, join(directory, 'profile')], { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill(), 60_000)
  try { process.exitCode = (await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })) ?? 1 }
  finally { clearTimeout(timer) }
} finally { rmSync(directory, { recursive: true, force: true }) }
