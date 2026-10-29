/**
 * [INPUT]: 依赖 Electron、esbuild 和内置浏览器自动化夹具。
 * [OUTPUT]: 使用临时 profile 运行真实内置浏览器页面操作、焦点及跨进程恢复验收。
 * [POS]: 手动浏览器冒烟入口，不触碰用户浏览器或外部网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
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
let server
try {
  const entry = join(directory, 'main.cjs')
  const restart = process.argv.includes('--restart')
  const fixture = restart ? 'browser-workspace-restart.ts' : process.argv.includes('--focus') ? 'browser-focus.ts' : 'browser-embedded.ts'
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/' + fixture, import.meta.url))], outfile: entry, platform: 'node', format: 'cjs', bundle: true, external: ['electron'] })
  let effects = 0, base = ''
  if (restart) {
    server = createServer((req, res) => {
      if (req.url === '/effect' && req.method === 'POST') { effects++; res.end('done'); return }
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<!doctype html><title>' + req.url + '</title><h1>Restart fixture</h1><input aria-label="Draft">')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = 'http://127.0.0.1:' + server.address().port
  }
  for (const phase of restart ? ['save', 'restore'] : ['']) {
    const child = spawn(electronBinary(), [entry, join(directory, 'profile'), phase, base], { env: electronEnvironment(), stdio: 'inherit' })
    const timer = setTimeout(() => child.kill(), 60_000)
    try { process.exitCode = (await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })) ?? 1 }
    finally { clearTimeout(timer) }
    if (process.exitCode !== 0) break
  }
  if (restart && process.exitCode === 0) { assert.equal(effects, 1, 'restoring must never replay the previous submission'); console.log('真实进程重启通过：页签、选中页、登录与网站草稿恢复，旧提交未重放') }
} finally {
  if (server) await new Promise(resolve => server.close(resolve))
  rmSync(directory, { recursive: true, force: true })
}
