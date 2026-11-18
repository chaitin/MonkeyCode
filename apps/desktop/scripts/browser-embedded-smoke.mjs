/**
 * [INPUT]: 依赖 Electron、esbuild 和内置浏览器自动化夹具。
 * [OUTPUT]: 使用临时 profile 运行页面操作、焦点、跨进程恢复及两代内核的下载、本地文件边界和新页生命周期验收。
 * [POS]: 手动浏览器冒烟入口，不触碰用户浏览器或外部网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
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
  const tabs = process.argv.includes('--tabs'), legacy = process.argv.includes('--legacy'), downloads = process.argv.includes('--downloads')
  const localFiles = process.argv.includes('--local-files')
  if (legacy && !tabs && !downloads && !localFiles) throw new Error('--legacy requires --tabs, --downloads or --local-files')
  const fixture = localFiles ? 'browser-local-files.ts' : downloads ? 'browser-embedded-downloads.ts' : tabs ? 'browser-tabs.ts' : restart ? 'browser-workspace-restart.ts' : process.argv.includes('--focus') ? 'browser-focus.ts' : 'browser-embedded.ts'
  const legacyPlatform = fileURLToPath(new URL('../../desktop-win7/src/adapters/platform.ts', import.meta.url))
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/' + fixture, import.meta.url))], outfile: entry, platform: 'node', format: 'cjs', target: legacy ? 'node16' : 'node22', bundle: true, external: ['electron'], inject: legacy ? [fileURLToPath(new URL('../../desktop-win7/src/compat/install.ts', import.meta.url))] : [], plugins: legacy ? [{ name: 'legacy-platform', setup(build) {
    build.onLoad({ filter: /[/\\]platform[/\\]modern\.ts$/ }, () => ({ contents: `export { platform as modernPlatform } from ${JSON.stringify(legacyPlatform)}`, loader: 'ts' }))
  } }] : [] })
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
  const binary = legacy ? createRequire(new URL('../../desktop-win7/package.json', import.meta.url))('electron') : electronBinary()
  for (const phase of restart ? ['save', 'restore'] : [legacy ? 'legacy' : '']) {
    const child = spawn(binary, [entry, join(directory, 'profile'), phase, base], { env: electronEnvironment(), stdio: 'inherit' })
    const timer = setTimeout(() => child.kill(), 60_000)
    try { process.exitCode = (await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })) ?? 1 }
    finally { clearTimeout(timer) }
    if (process.exitCode !== 0) break
    if (localFiles) assert.ok(existsSync(join(directory, 'profile', 'local-files-passed')), '本地预览夹具必须完成全部断言，不能提前退出')
  }
  if (restart && process.exitCode === 0) { assert.equal(effects, 1, 'restoring must never replay the previous submission'); console.log('真实进程重启通过：页签、选中页、登录与网站草稿恢复，旧提交未重放') }
} finally {
  if (server) await new Promise(resolve => server.close(resolve))
  rmSync(directory, { recursive: true, force: true })
}
