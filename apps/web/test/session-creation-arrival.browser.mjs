/**
 * [INPUT]: 真实创建页、正式会话、发送编排与生产样式；使用隔离预览运行时。
 * [OUTPUT]: 验证过渡页立即入场、快速创建不打断、慢创建不补播、迟到提交不重播、交接原位及后续发送保留动画。
 * [POS]: node apps/web/test/session-creation-arrival.browser.mjs；覆盖宽窄屏与减少动态效果，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, watch: null },
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1440, 390]) {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      for (const timing of ['fast', 'slow', 'late-submission']) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
        await page.addInitScript(() => {
          const state = window.creationArrival = { animations: [] }
          const animate = Element.prototype.animate
          Element.prototype.animate = function (...args) {
            const animation = animate.apply(this, args)
            if (this.classList.contains('message-arrival-snapshot')) {
              animation.pause()
              state.animations.push(animation)
            }
            return animation
          }
        })
        await page.goto(new URL('/test/session-controls-preview.html?scene=session-creation', server.resolvedUrls.local[0]).href)
        await page.locator('.conversation-composer').waitFor()
        const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const bubble = page.locator('.chat-main .chat-message[data-role="user"] > .bg-primary')
        const before = await bubble.boundingBox()
        const animated = reducedMotion === 'no-preference'
        assert.equal(await page.locator('.message-arrival-snapshot').count(), animated ? 1 : 0, '创建回执前已开始首条入场')
        if (animated) {
          assert.equal(await bubble.evaluate(node => getComputedStyle(node).visibility), 'hidden')
          assert.equal(await page.evaluate(() => window.creationArrival.animations[0].effect.getTiming().duration), 260)
          await page.evaluate(() => { window.creationArrival.animations[0].currentTime = 260 * 0.62 })
          await frames()
          assert.ok(Math.abs(await page.locator('.message-arrival-snapshot').evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m42) + 24) < 0.1)
        }
        await page.evaluate(async () => {
          const { useSessions: store } = await import('/src/features/sessions/store.ts')
          const { createSessionSender, reconcileSendArrival } = await import('/src/features/sessions/submission.ts')
          const { useSessionCreations, updateSessionCreation } = await import('/src/features/sessions/creation.ts')
          const state = window.creationArrival
          const id = 'preview-session'
          const [token, creation] = Object.entries(useSessionCreations.getState().entries)[0]
          state.patch = changes => store.setState(s => ({ views: { ...s.views, [id]: reconcileSendArrival({ ...s.views[id], ...changes }) } }))
          state.view = () => store.getState().views[id]
          state.patch({
            messages: [], initializing: true, status: 'created', loading: null,
            submission: { id: 'creation-input', text: creation.text, attachments: [] },
          })
          const send = createSessionSender({
            epoch: () => 1, current: () => true, view: key => store.getState().views[key],
            patch: (key, update) => store.setState(s => ({ views: { ...s.views, [key]: update(s.views[key]) } })),
            latest: async () => {},
            queue: async request => {
              await new Promise(resolve => { state.pending = resolve })
              state.patch({ status: 'running', messages: [...state.view().messages, {
                id: 'accepted:' + request.id, queueMessageId: request.id, role: 'user', at: Date.now(),
                parts: [{ type: 'text', text: request.text }],
              }] })
            },
          })
          state.send = (messageId = 'creation-input') => {
            state.result = send(id, creation.text, [], [], messageId).finally(() => state.patch({ initializing: false }))
          }
          state.accept = async () => { state.pending(); await state.result }
          state.created = () => updateSessionCreation(token, { sessionId: id })
        })
        if (timing === 'slow' && animated) {
          await page.evaluate(() => window.creationArrival.animations[0].finish())
          await page.waitForFunction(() => !document.querySelector('.message-arrival-snapshot'))
          assert.equal(await page.locator('.session-page-header').count(), 0, '动效结束不代表创建完成')
        }
        await page.evaluate(timing => {
          const state = window.creationArrival
          if (timing !== 'late-submission') state.send()
          state.created()
        }, timing)
        if (animated && timing !== 'slow') {
          await frames()
          assert.equal(await page.locator('.session-page-header').count(), 0, '快速创建只等待气泡落定，不截断当前动画')
          assert.equal(await page.evaluate(() => window.creationArrival.animations.length), 1)
          await page.evaluate(() => window.creationArrival.animations[0].finish())
        }
        await page.locator('.session-page-header').waitFor()
        if (timing === 'late-submission') await page.evaluate(() => { window.creationArrival.send() })
        await page.waitForFunction(() => !window.creationArrival.view().messageArrival && !document.querySelector('.message-arrival-snapshot'))
        await frames()
        assert.equal(await bubble.evaluate(node => getComputedStyle(node).visibility), 'visible')
        const after = await bubble.boundingBox()
        for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(after[key] - before[key]) < 0.02, '交接时气泡保持原位：' + key)
        await page.evaluate(() => window.creationArrival.accept())
        await frames()
        const accepted = await bubble.boundingBox()
        assert.ok(Math.abs(accepted.y - after.y) < 0.02, '正式回执不再次移动气泡')
        assert.equal(await page.evaluate(() => window.creationArrival.animations.length), animated ? 1 : 0, '创建页与正式会话合计只播一次')
        assert.equal(await page.locator('[data-message-arrival]').count(), 0)

        await page.evaluate(() => {
          window.creationArrival.patch({ status: 'idle' })
          window.creationArrival.send('next-input')
        })
        await page.evaluate(() => window.creationArrival.accept())
        if (animated) {
          await page.locator('.message-arrival-snapshot').waitFor()
          assert.equal(await page.evaluate(() => window.creationArrival.animations.length), 2, '后续普通发送仍有动画')
          await page.evaluate(() => window.creationArrival.animations[1].finish())
        }
        await page.waitForFunction(() => !window.creationArrival.view().messageArrival && !document.querySelector('.message-arrival-snapshot'))
        assert.deepEqual(errors, [])
        console.log('创建气泡连续交接通过', { width, reducedMotion, timing })
        await page.close()
      }
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
