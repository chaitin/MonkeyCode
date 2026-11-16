/**
 * [INPUT]: 真实会话页、输入框、发送编排和贴底库，生产 CSS 与隔离预览运行时。
 * [OUTPUT]: 验证上翻后空闲发送、快速回执、等待回执、多行输入收缩及流式跟随与退出；运行中入队由气泡回归单独覆盖。
 * [POS]: node apps/web/test/transcript-scroll.browser.mjs；只替换入队应答，不调用模型或真实工作区。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-transcript-scroll-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, reducedMotion })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
    await page.goto(new URL('/test/session-controls-preview.html?scene=session', server.resolvedUrls.local[0]).href)
    const scroller = page.locator('.chat-scroll')
    const input = page.locator('textarea.composer-input')
    await input.waitFor()
    await page.evaluate(async () => {
      const { useSessions: store } = await import('/src/features/sessions/store.ts')
      const { createSessionSender } = await import('/src/features/sessions/submission.ts')
      const id = 'preview-session'
      const view = () => store.getState().views[id]
      const patch = changes => store.setState(state => ({ views: { ...state.views, [id]: { ...state.views[id], ...changes } } }))
      let slow = false, accept, sequence = 0
      store.setState({ send: createSessionSender({
        epoch: () => 0, current: () => true, view,
        patch: (_id, update) => store.setState(state => ({ views: { ...state.views, [id]: update(state.views[id]) } })),
        latest: async () => { throw new Error('此场景已经在最新区间') },
        queue: async request => {
          if (slow) await new Promise(resolve => { accept = resolve })
          patch({ status: 'running', messages: [...view().messages, { id: request.id, queueMessageId: request.id, role: 'user', at: Date.now(), parts: [{ type: 'text', text: request.text }] }] })
        },
      }) })
      patch({ status: 'idle', queue: { paused: false, messages: [] }, olderCursor: null, newerCursor: null, messages: Array.from({ length: 36 }, (_, i) => ({
        id: `history-${i}`, role: i % 2 ? 'assistant' : 'user', at: Date.now(),
        parts: [{ type: 'text', text: `第 ${i + 1} 条历史消息。\n\n${'这段正文用于验证长会话里的阅读位置。'.repeat(12)}` }],
      })) })
      window.transcriptScroll = {
        idle: () => patch({ status: 'idle' }),
        slow: () => { slow = true },
        accept: () => { slow = false; accept() },
        submission: () => view().submission?.id,
        appendReply: () => patch({ status: 'running', messages: [...view().messages, { id: `reply-${++sequence}`, role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: '新增回复内容。\n\n'.repeat(12) }] }] }),
      }
    })
    const bottom = () => page.waitForFunction(() => {
      const node = document.querySelector('.chat-scroll')
      return node && node.scrollHeight - node.clientHeight - node.scrollTop <= 2
    })
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const up = async () => {
      await scroller.hover()
      await page.mouse.wheel(0, -650)
      await page.waitForFunction(() => {
        const node = document.querySelector('.chat-scroll')
        return node.scrollHeight - node.clientHeight - node.scrollTop > 300
      })
      await settle()
      await page.locator('.chat-latest-button').waitFor()
    }
    const position = () => scroller.evaluate(node => node.scrollTop)
    const keepsReading = async () => {
      const before = await position()
      await page.evaluate(() => window.transcriptScroll.appendReply())
      await settle()
      assert.ok(Math.abs(await position() - before) < 2, '后台回复不能把用户从历史拉回底部')
    }

    await bottom()
    await up()
    await keepsReading()
    // 本轮结束后发送；运行中发送只入队，不会出现提交占位。
    await page.evaluate(() => window.transcriptScroll.idle())
    // 同一微任务内完成入队；发送中的占位可能根本不提交到 DOM。
    await input.fill('快速发送后回到底部')
    await input.press('Enter')
    await bottom()
    assert.equal(await input.inputValue(), '')
    await page.evaluate(() => window.transcriptScroll.appendReply())
    await bottom()
    await up()
    await keepsReading()

    // 高输入框在发送时收缩，消息区与内容会在同一次提交改变尺寸。
    await page.evaluate(() => window.transcriptScroll.idle())
    await input.fill(Array.from({ length: 12 }, (_, i) => `多行草稿 ${i + 1}`).join('\n'))
    await page.evaluate(() => window.transcriptScroll.slow())
    await page.locator('.composer-send').click()
    await page.waitForFunction(() => Boolean(window.transcriptScroll.submission()))
    await bottom()
    assert.equal(await page.locator('[data-message-id^="submission:"]').count(), 1)
    await up()
    const reading = await position()
    await page.evaluate(() => window.transcriptScroll.accept())
    await page.waitForFunction(() => !window.transcriptScroll.submission())
    await settle()
    assert.ok(Math.abs(await position() - reading) < 2, '迟到回执不能再次覆盖用户的上翻')

    // 连续发送必须每次都恢复贴底；点击和 Enter 走同一行为。
    await page.evaluate(() => window.transcriptScroll.idle())
    await input.fill('再次发送')
    await page.locator('.composer-send').click()
    await bottom()
    await page.evaluate(() => window.transcriptScroll.appendReply())
    await bottom()
    assert.equal(await page.locator('.chat-latest-button').count(), 0)
    assert.deepEqual(errors, [])
    await page.screenshot({ path: join(output, `${reducedMotion}.png`), animations: 'disabled' })
    await page.close()
  }
  process.stdout.write(`通过：上翻后发送、快速/延迟回执、多行输入收缩、后续输出跟随与手动退出，以及减少动态效果。截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
