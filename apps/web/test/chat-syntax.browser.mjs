/** 真实聊天围栏与生产资源；拦截语法分包验证备用着色和重试。 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = mkdtempSync(join(tmpdir(), 'monkey-file-syntax-'))
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' }
const chatInput = 'test/markdown-code-preview.html'
await build({ ...config, build: { outDir, reportCompressedSize: false, rollupOptions: { input: join(root, chatInput) } } })
const server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0, headers: { 'Content-Security-Policy': "script-src 'self'; style-src 'self' 'unsafe-inline'" } } })
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p))
let browser
try {
  browser = await chromium.launch({ executablePath })
  for (const theme of ['light', 'dark', 'backup']) {
    const page = await browser.newPage({ colorScheme: theme === 'dark' ? 'dark' : 'light' })
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(dark => {
      if (window.top !== window) return
      localStorage.setItem('monkeyai:theme', dark ? 'dark' : 'light')
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async s => { document.documentElement.dataset.copied = s } } })
    }, theme === 'dark')
    const unavailable = /\/assets\/(?:go|html|elixir)-[^/]+\.js$/
    if (theme === 'backup') await page.route(unavailable, route => route.abort())
    const chat = new URL(chatInput, server.resolvedUrls.local[0]); chat.search = '?syntax&theme=' + (theme === 'dark' ? 'dark' : 'light')
    await page.goto(chat.href)
    const block = label => page.locator('[data-code-case="' + label + '"]')
    await block('stream').locator('pre[data-syntax="streaming"]').waitFor()
    await page.getByRole('button', { name: '完成代码块' }).click()
    for (const [label, status] of [['stream', theme === 'backup' ? 'backup' : 'ready'], ['py', 'ready'], ['elixir', theme === 'backup' ? 'failed' : 'ready'], ['plain', 'plain'], ['unknown-language', 'plain']]) {
      const area = block(label), body = area.locator('pre[data-syntax="' + status + '"]'); await body.waitFor()
      assert.equal(await area.getByRole('button', { name: '重试语法高亮' }).count(), status === 'failed' ? 1 : 0)
      const colors = await body.locator('span[style]').evaluateAll(nodes => new Set(nodes.map(n => getComputedStyle(n).color)).size)
      assert.ok(['ready', 'backup'].includes(status) ? colors > 1 : colors === 0, label + ': ' + status)
      assert.ok((await body.textContent()).includes('"ready"'))
    }
    if (theme === 'backup') {
      await page.unroute(unavailable)
      await block('elixir').getByRole('button', { name: '重试语法高亮' }).click()
      await block('elixir').locator('pre[data-syntax="ready"]').waitFor()
    }
    assert.deepEqual(errors, []); await page.close(); console.log('聊天片段验收通过：' + theme)
  }
  console.log('已验证的正式构建：' + outDir)
} finally { await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve)) }
