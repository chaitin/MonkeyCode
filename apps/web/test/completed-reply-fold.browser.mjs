/**
 * [INPUT]: 真实会话页、生产样式与隔离的 reply-fold 预览。
 * [OUTPUT]: 验证结束后仅保留一个执行过程入口且展开直接显示步骤、重复展开与收起的逐帧高度动画、内部开合选择保留、搜索揭示与无最终答复的回退，保存实际效果截图。
 * [POS]: node apps/web/test/completed-reply-fold.browser.mjs；不连接真实账号或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-completed-reply-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1440, 390]) {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      const base = server.resolvedUrls.local[0]
      await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(base) ? route.abort() : route.continue())
      await page.goto(new URL('/test/session-controls-preview.html?scene=session&reply-fold' + (width === 390 ? '&dark' : ''), base).href)
      await page.locator('[data-message-id="assistant"]').waitFor()
      const row = page.locator('[data-message-id="assistant"]')
      const history = row.locator('.completed-reply-history')
      const toggle = history.locator('> [data-slot="collapsible-trigger"]')
      const intro = row.getByText('我先检查现有的对话展示方式。', { exact: true })
      const final = row.getByText('已经折叠。现在默认只显示最后这条回复。', { exact: true })
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      assert.equal(await intro.isVisible(), false)
      await final.waitFor({ state: 'visible' })
      await page.screenshot({ path: join(output, `collapsed-${width}-${reducedMotion}.png`) })
      const sampleToggle = () => history.evaluate(root => new Promise(resolve => {
        const button = root.querySelector(':scope > [data-slot="collapsible-trigger"]')
        const panel = root.querySelector(':scope > [data-slot="collapsible-content"]')
        const scroller = root.closest('.chat-scroll')
        const started = performance.now()
        const samples = []
        const read = () => ({
          height: panel.getBoundingClientRect().height,
          top: button.getBoundingClientRect().top,
          scroll: scroller.scrollTop,
        })
        samples.push(read())
        button.click()
        const tick = () => {
          samples.push(read())
          if (performance.now() - started < 450) requestAnimationFrame(tick)
          else resolve(samples)
        }
        requestAnimationFrame(tick)
      }))
      const verifyMotion = (samples, opening) => {
        const first = samples[0].height, last = samples.at(-1).height
        assert.ok(opening ? last > first + 20 : first > last + 20, '开合必须改变实际高度')
        const middle = samples.filter(sample => sample.height > Math.min(first, last) + 1 && sample.height < Math.max(first, last) - 1)
        if (reducedMotion === 'reduce') assert.equal(middle.length, 0, '减少动态效果时直接切换')
        else assert.ok(middle.length >= 3, '每次开合都应有连续中间高度，不能瞬间弹出：' + JSON.stringify(samples))
        if (opening) {
          assert.ok(Math.max(...samples.map(s => s.top)) - Math.min(...samples.map(s => s.top)) < 1.5, '手动展开时标题不漂移')
          assert.ok(Math.max(...samples.map(s => s.scroll)) - Math.min(...samples.map(s => s.scroll)) < 1.5, '手动展开不继续贴底')
        }
      }
      verifyMotion(await sampleToggle(), true)
      await intro.waitFor({ state: 'visible' })
      await final.waitFor({ state: 'visible' })
      await page.screenshot({ path: join(output, `expanded-${width}-${reducedMotion}.png`) })
      await toggle.focus()
      await page.keyboard.press('Enter')
      await intro.waitFor({ state: 'hidden' })
      // 保留挂载的内容也必须在第二次展开时重新播放高度过渡。
      verifyMotion(await sampleToggle(), true)
      assert.equal(await row.locator('.execution-summary-label').filter({ hasText: /^执行过程$/ }).count(), 1, '只保留外层执行过程入口')
      const tool = history.locator('.execution-tool').first()
      await tool.waitFor({ state: 'visible' })
      const toolToggle = tool.locator('[data-slot="collapsible-trigger"]').first()
      assert.equal(await toolToggle.getAttribute('aria-expanded'), 'false', '工具详情仍默认收起')
      await toolToggle.click()
      await history.locator('.execution-thought-trigger').first().click()
      const thought = history.getByText('保留最终答复，把检查和操作过程放进可展开的入口。', { exact: true })
      await thought.waitFor({ state: 'visible' })
      await history.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished)))
      verifyMotion(await sampleToggle(), false)
      verifyMotion(await sampleToggle(), true)
      assert.equal(await toolToggle.getAttribute('aria-expanded'), 'true', '外层重复开合保留工具详情选择')
      assert.equal(await thought.isVisible(), true, '外层重复开合也保留思考正文的展开状态')
      verifyMotion(await sampleToggle(), false)
      const patch = changes => page.evaluate(async changes => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        store.setState(s => ({ views: { ...s.views, 'preview-session': { ...s.views['preview-session'], ...changes } } }))
      }, changes)
      const original = await page.evaluate(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        return store.getState().views['preview-session'].messages
      })
      await patch({ status: 'running', messages: original.map(m => m.id === 'assistant' ? { ...m, endedAt: undefined } : m) })
      await intro.waitFor({ state: 'visible' })
      assert.equal(await history.count(), 0, '运行中不提前折叠')
      await patch({ status: 'idle', messages: original })
      await toggle.waitFor()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '真实结束后默认收起')
      await patch({ searchMatch: { messageId: 'assistant', query: '检查', start: 2, end: 4 } })
      await intro.waitFor({ state: 'visible' })
      await toggle.click()
      await intro.waitFor({ state: 'hidden' })
      await patch({ toolCalls: { inspect: { id: 'inspect', name: 'Read', title: 'Read', kind: 'read', status: 'completed', summary: '迟到的小结' } } })
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '迟到小结不覆盖手动收起')
      await patch({ searchMatch: undefined, messages: original.map(m => m.id === 'assistant' ? { ...m, parts: [{ type: 'text', text: '开始检查。' }, { type: 'tool_call', toolCallId: 'inspect' }] } : m) })
      await row.getByText('开始检查。', { exact: true }).waitFor({ state: 'visible' })
      assert.equal(await history.count(), 0, '停止在工具中间不冒充已有最终答复')
      await patch({ messages: original.map(m => m.id === 'assistant' ? { ...m, parts: [...m.parts, { type: 'error', reason: '测试错误提示' }] } : m) })
      await row.getByText('测试错误提示', { exact: true }).waitFor({ state: 'visible' })
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '错误提示不藏进过程')
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({ width, reducedMotion, result: 'passed' }))
      await page.close()
    }
  }
  console.log('截图目录：' + output)
} finally {
  await browser?.close()
  await server.close()
}
