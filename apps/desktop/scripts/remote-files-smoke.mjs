/**
 * [INPUT]: 依赖真实 Electron、esbuild 与原生远端文件读取夹具。
 * [OUTPUT]: 在临时 profile 中验证文件预览、下载和网络失败诊断。
 * [POS]: 文件消费的原生网络回归入口；不连接用户设备或真实控制面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-remote-files-'))
try {
  const entry = join(directory, 'main.cjs')
  await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/remote-files.ts', import.meta.url))],
    outfile: entry, platform: 'node', format: 'cjs', bundle: true, external: ['electron'],
  })
  const child = spawn(require('electron'), [...electronSmokeArguments(entry), directory], { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try { process.exitCode = (await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })) ?? 1 }
  finally { clearTimeout(timer) }
} finally { rmSync(directory, { recursive: true, force: true }) }
