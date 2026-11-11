/**
 * [INPUT]: 真实会话页、贴底库和生产样式，复用隔离预览并控制历史读取完成时机。
 * [OUTPUT]: 逐帧验证整块历史淡入、先定位后显示、快速切换隔离、加载提示，以及分页与流式更新不重播。
 * [POS]: node apps/web/test/transcript-reveal.browser.mjs；覆盖宽窄窗口与减少动态效果，不连接真实账号。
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
  plugins: [{
    name: 'transcript-reveal-fixture', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/test/session-controls-preview.ts')) return
      const marker = 'const router = createMemoryRouter(routes, { initialEntries })'
      assert.ok(source.includes(marker))
      return source.replace(marker, marker + '\nwindow.transcriptMotionRouter = router')
    },
  }],
  server: { host: '127.0.0.1', port: 0 },
})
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
      await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
      await page.goto(new URL('/test/session-controls-preview.html?scene=session', server.resolvedUrls.local[0]).href)
      await page.locator('.chat-history-reveal[data-transcript-revealed="true"]').waitFor()
      const frames = (count = 6) => page.evaluate(count => new Promise(resolve => {
        const tick = () => --count ? requestAnimationFrame(tick) : resolve()
        requestAnimationFrame(tick)
      }), count)
      await page.evaluate(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        const base = store.getState().views['preview-session']
        const state = window.transcriptMotion = { pending: new Map(), samples: [], tracking: false }
        state.patch = (id, changes) => store.setState(s => ({ views: { ...s.views, [id]: { ...s.views[id], ...changes } } }))
        const views = Object.fromEntries(['preview-weekly', 'preview-login', 'preview-error'].map(id => [id, {
          ...base, id, status: 'idle', loading: null, initializing: false,
          olderCursor: null, newerCursor: null, queue: { paused: false, messages: [] },
          messages: Array.from({ length: 36 }, (_, i) => ({
            id: id + '-' + i, role: i % 2 ? 'assistant' : 'user', at: Date.now(),
            parts: [{ type: 'text', text: '第 ' + (i + 1) + ' 条历史消息。\n\n' + '这段正文用于验证切换时先定位再淡入。'.repeat(12) }],
          })),
        }]))
        store.setState({
          views: { ...store.getState().views, ...views },
          open: async id => {
            state.patch(id, { loading: 'refresh' })
            const error = await new Promise(resolve => state.pending.set(id, resolve))
            state.patch(id, { loading: null, ...(error ? { messages: [], historyError: '历史读取失败' } : {}) })
          },
        })
        state.finish = (id, error = false) => { state.pending.get(id)(error); state.pending.delete(id) }
        state.start = () => {
          state.samples = []
          state.tracking = true
          const sample = () => {
            if (!state.tracking) return
            const content = document.querySelector('.chat-history-reveal')
            const scroller = document.querySelector('.chat-scroll')
            const input = document.querySelector('.conversation-composer')
            const header = document.querySelector('.session-page-header')
            if (content && scroller) state.samples.push({
              message: content.querySelector('[data-message-id]')?.dataset.messageId,
              revealed: content.dataset.transcriptRevealed === 'true',
              opacity: Number(getComputedStyle(content).opacity),
              transform: getComputedStyle(content).transform,
              distance: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
              inputOpacity: input && getComputedStyle(input).opacity,
              headerOpacity: header && getComputedStyle(header).opacity,
            })
            requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        }
        state.stop = () => { state.tracking = false; return state.samples }
      })
      const navigate = id => page.evaluate(id => window.transcriptMotionRouter.navigate('/sessions/' + id), id)
      const loading = id => page.waitForFunction(id => window.transcriptMotion.pending.has(id), id)
      const finish = id => page.evaluate(id => window.transcriptMotion.finish(id), id)
      const shown = () => page.waitForFunction(() => {
        const content = document.querySelector('.chat-history-reveal')
        return content?.dataset.transcriptRevealed === 'true' && getComputedStyle(content).opacity === '1'
      })
      const hidden = () => page.evaluate(() => {
        const content = document.querySelector('.chat-history-reveal')
        const scroller = document.querySelector('.chat-scroll')
        return {
          opacity: getComputedStyle(content).opacity, visibility: getComputedStyle(content).visibility,
          laidOut: scroller.scrollHeight > scroller.clientHeight,
          spinner: [...document.querySelectorAll('.chat-history-status')].some(node => node.checkVisibility()),
        }
      })

      await page.evaluate(() => window.transcriptMotion.start())
      await navigate('preview-weekly')
      await loading('preview-weekly')
      await frames()
      assert.deepEqual(await hidden(), { opacity: '0', visibility: 'hidden', laidOut: true, spinner: true }, '等待加载时保留布局和独立加载提示，不显示旧历史')
      await finish('preview-weekly')
      await shown()
      const samples = (await page.evaluate(() => window.transcriptMotion.stop())).filter(sample => sample.message?.startsWith('preview-weekly-'))
      assert.ok(samples.some(sample => !sample.revealed))
      const visible = samples.filter(sample => sample.revealed)
      assert.ok(visible.length > 0)
      assert.ok(visible.every(sample => Math.abs(sample.distance) <= 2), '历史显示前必须完成贴底：' + JSON.stringify(visible))
      assert.ok(samples.every(sample => sample.transform === 'none'), '切换不添加上下位移')
      assert.ok(samples.every(sample => sample.inputOpacity === '1' && sample.headerOpacity === '1'), '输入区与页头不参与淡入')
      assert.equal(visible.some(sample => sample.opacity > 0 && sample.opacity < 1), reducedMotion === 'no-preference')
      assert.equal(await page.locator('.chat-history-reveal').evaluate(node => getComputedStyle(node).transitionDuration), reducedMotion === 'reduce' ? '0s' : '0.3s')
      assert.ok(await page.locator('.chat-message').evaluateAll(nodes => nodes.every(node => getComputedStyle(node).opacity === '1')), '不对单条消息分别播放')

      // 已显示的同一会话不能因为历史翻页、刷新或新回复重新隐藏。
      await page.evaluate(() => {
        const state = window.transcriptMotion
        state.content = document.querySelector('.chat-history-reveal')
        state.start()
        state.patch('preview-weekly', { loading: 'older' })
      })
      await frames()
      await page.evaluate(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        const id = 'preview-weekly'
        window.transcriptMotion.patch(id, { loading: null, status: 'running', messages: [
          { id: 'earlier', role: 'user', at: 1, parts: [{ type: 'text', text: '更早的消息' }] },
          ...store.getState().views[id].messages,
          { id: 'new-reply', role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: '新回复' }] },
        ] })
      })
      await frames()
      assert.equal(await page.evaluate(() => window.transcriptMotion.content === document.querySelector('.chat-history-reveal')), true)
      const updates = await page.evaluate(() => window.transcriptMotion.stop())
      assert.ok(updates.every(sample => sample.revealed && sample.opacity === 1), '后续更新不能重播淡入')

      // 前一个会话的迟到完成不能提前揭示正在加载的下一个会话。
      await navigate('preview-login')
      await loading('preview-login')
      await frames(2)
      await navigate('preview-weekly')
      await loading('preview-weekly')
      await finish('preview-login')
      await frames()
      assert.equal((await hidden()).opacity, '0')
      await finish('preview-weekly')
      await shown()

      await navigate('preview-error')
      await loading('preview-error')
      await page.evaluate(() => window.transcriptMotion.finish('preview-error', true))
      await shown()
      await page.locator('.chat-history-reveal [role="alert"]').waitFor()
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({ width, reducedMotion, fadeFrames: visible.length, result: 'passed' }))
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
