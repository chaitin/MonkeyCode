/**
 * [INPUT]: 真实会话页、生产 CSS 与隔离消息夹具。
 * [OUTPUT]: 逐帧验证文件列表及技术详情确有动画，展开期间标题与滚动位置不漂移，结束时间随内容自然移动。
 * [POS]: node apps/web/test/disclosure-motion.browser.mjs；不连接账号、不执行工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-disclosure-motion-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
let browser
const results = []
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'no-preference' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.resolvedUrls.local[0] + 'test/session-controls-preview.html?scene=session&idle')
    await page.locator('.conversation-composer').waitFor()
    async function fixture(preview = false) {
      await page.evaluate(async preview => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        const now = Date.now()
        const call = { id: 'call', name: 'Bash', title: 'Bash', status: 'completed', input: { command: 'pwd' }, output: '/workspace' }
        useSessions.setState(state => ({ views: { ...state.views, 'preview-session': {
          ...state.views['preview-session'], status: 'idle', loading: null, tasks: [], plan: [], ask: null, question: null,
          olderCursor: null, newerCursor: null, queue: { paused: false, messages: [] }, toolCalls: { call }, files: [],
          messages: [
            { id: 'user', role: 'user', parts: [{ type: 'text', text: '展示文件列表' }], at: now - 60000 },
            { id: 'assistant', role: 'assistant', parts: [
              { type: 'text', text: Array.from({ length: 35 }, (_, n) => '这是一段用于核对展开位置的回复 ' + n + '。').join('\n\n') },
              { type: 'tool_call', toolCallId: 'call' },
              { type: 'text', text: '文件已经保存，可以继续修改。' },
            ], files: Array.from({ length: preview ? 5 : 1 }, (_, n) => ({ path: n === 0 ? (preview ? '说明.md' : 'gen_doc.py') : 'src/file-' + n + '.ts', operation: 'created' })), at: now, startedAt: now - 57000, endedAt: now },
          ],
        } } }))
      }, preview)
      await page.locator('.reply-files-trigger').waitFor()
      await page.evaluate(() => document.fonts.ready)
      await page.evaluate(() => { const s = document.querySelector('.chat-scroll'); s.scrollTop = s.scrollHeight })
      await page.waitForFunction(() => { const s = document.querySelector('.chat-scroll'); return s.scrollHeight - s.clientHeight - s.scrollTop < 3 })
      // 等初次贴底收敛，不把页面挂载混进展开采样。
      await page.evaluate(() => new Promise(resolve => {
        let count = 0
        function frame() { if (++count === 30) resolve(); else requestAnimationFrame(frame) }
        requestAnimationFrame(frame)
      }))
    }
    async function sample(trigger, body, footer = '.message-footer[data-role="assistant"]') {
      return page.evaluate(({ trigger, body, footer }) => new Promise(resolve => {
        const button = document.querySelector(trigger), scroller = document.querySelector('.chat-scroll')
        const start = performance.now(), samples = []
        const read = () => ({
          t: performance.now() - start,
          top: button.getBoundingClientRect().top,
          scroll: scroller.scrollTop,
          height: document.querySelector(body)?.getBoundingClientRect().height ?? 0,
          footer: document.querySelector(footer)?.getBoundingClientRect().top ?? null,
        })
        samples.push(read())
        button.click()
        function tick() {
          samples.push(read())
          if (performance.now() - start < 600) requestAnimationFrame(tick)
          else resolve(samples)
        }
        requestAnimationFrame(tick)
      }), { trigger, body, footer })
    }
    function verify(samples, name) {
      const first = samples[0], last = samples.at(-1)
      const range = key => Math.max(...samples.map(s => s[key])) - Math.min(...samples.map(s => s[key]))
      const intermediate = samples.filter(s => s.height > Math.min(first.height, last.height) + 1 && s.height < Math.max(first.height, last.height) - 1)
      const reversals = samples.slice(1).filter((s, n) => s.height < samples[n].height - 0.5).length
      const summary = { width, name, intermediate: intermediate.length, titleDrift: range('top'), scrollDrift: range('scroll'), footerMovement: last.footer - first.footer, heightChange: last.height - first.height, reversals }
      results.push({ ...summary, samples })
      console.log(JSON.stringify(summary))
      assert.ok(intermediate.length >= 3, name + ' 应有连续展开动画，不能瞬间弹出')
      assert.ok(summary.titleDrift < 1.5, name + ' 标题不能被贴底滚动拉动')
      assert.ok(summary.scrollDrift < 1.5, name + ' 手动展开不应继续贴底')
      assert.ok(summary.footerMovement > 15, name + ' 结束时间应自然下移而非固定')
      assert.equal(reversals, 0, name + ' 高度不能中途回缩')
      assert.ok(samples.every(s => s.footer >= first.footer - 1), name + ' 结束时间不能先向上跳再往下长')
      assert.ok(samples.every(s => Math.abs((s.footer - first.footer) - (s.height - first.height)) < 1.5), name + ' 结束时间每帧都应跟随内容高度，不额外位移')
    }
    await fixture(false)
    const single = await sample('.reply-files-trigger', '.reply-files-body')
    verify(single, '单文件')
    await page.locator('.reply-files-trigger').click()
    await page.waitForFunction(() => document.querySelector('.reply-files-trigger').getAttribute('aria-expanded') === 'false')
    await page.locator('.reply-files-trigger').focus()
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('.changed-file-row').isVisible(), true, '键盘仍可展开')
    await page.locator('.reply-files-trigger').click()
    await page.locator('.execution-summary').click()
    await page.waitForFunction(() => document.querySelector('.execution-trace').getAnimations({ subtree: true }).every(a => a.playState !== 'running'))
    await page.locator('.execution-tool-trigger').click()
    await page.locator('.tool-call-details > summary').waitFor()
    await page.waitForFunction(() => document.querySelector('.execution-trace').getAnimations({ subtree: true }).every(a => a.playState !== 'running'))
    const technical = await sample('.tool-call-details > summary', '.tool-call-details > .execution-motion')
    verify(technical, '技术详情')
    await page.screenshot({ path: join(output, width + '-details.png') })
    await fixture(true)
    const filesTrigger = page.locator('.reply-files-trigger')
    // 保留消息 id 的数据更新不会重置用户选择。
    if (await filesTrigger.getAttribute('aria-expanded') === 'true') await filesTrigger.click()
    await page.waitForFunction(() => document.querySelector('.reply-files-body').getAnimations().length === 0)
    const multiple = await sample('.reply-files-trigger', '.reply-files-body')
    verify(multiple, '带预览的多文件')
    await page.screenshot({ path: join(output, width + '-files.png') })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await filesTrigger.click()
    const reduced = await sample('.reply-files-trigger', '.reply-files-body')
    assert.equal(await page.locator('.reply-files-body').evaluate(node => node.getAnimations().length), 0, '减少动态效果时无高度动画')
    assert.ok(reduced.at(-1).height > 0)
    await page.close()
    assert.deepEqual(errors, [])
  }
} finally {
  writeFileSync(join(output, 'samples.json'), JSON.stringify(results, null, 2))
  await browser?.close()
  await server.close()
  console.log('逐帧记录与截图：' + output)
}
