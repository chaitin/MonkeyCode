/**
 * [INPUT]: 真实创建页、会话页、历史读取、ACP 通知与生产样式；只替换运行时应答。
 * [OUTPUT]: 逐帧验证首条提交解锁和模型首次回复不重读历史、不重挂滚动区、不移动用户气泡；重连与重开仍读取历史。
 * [POS]: node apps/web/test/session-creation-refresh.browser.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error',
  plugins: [{
    name: 'creation-refresh-fixture', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/test/session-controls-preview.ts')) return
      // 现有预览把 open 替成空函数；保存真实入口，避免回归绕过历史读取。
      const marker = '  useSessions.setState({\n    // 侧栏'
      assert.ok(source.includes(marker))
      const router = 'const router = createMemoryRouter(routes, { initialEntries })'
      assert.ok(source.includes(router))
      return source
        .replace(marker, '  window.creationRealOpen = useSessions.getState().open;\n' + marker)
        .replace(router, router + '\nwindow.creationRouter = router')
    },
  }],
  server: { host: '127.0.0.1', port: 0, strictPort: false },
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1440, 390]) {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(new URL('/test/session-controls-preview.html?scene=session-creation', server.resolvedUrls.local[0]).href)
      await page.getByRole('status').filter({ hasText: '正在创建任务' }).waitFor()
      const bubble = page.locator('.chat-message[data-role="user"] > .bg-primary')
      const initial = await bubble.boundingBox()
      await page.evaluate(async protocolVersion => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        const { installPreviewRuntime } = await import('/test/helpers/preview-runtime.ts')
        const id = 'preview-session'
        const state = window.creationRefresh = { reads: 0, samples: [], tracking: false, pending: [] }
        const runtime = installPreviewRuntime(request => {
          if (request.method === 'initialize') return { protocolVersion, agentCapabilities: {} }
          if (request.method === '_monkeyai/session/messages') {
            state.reads++
            return new Promise(resolve => state.pending.push(() => {
              const view = store.getState().views[id]
              resolve({
                session: { id, cwd: view.cwd, mode: view.mode, status: view.status, createdAt: '', updatedAt: '' },
                messages: view.messages, toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 100,
              })
            }))
          }
          if (request.method === '_monkeyai/session/outline') return { entries: [] }
          return {}
        })
        const { connect } = await import('/src/services/acp')
        await connect()
        state.patch = changes => store.setState(s => ({ views: { ...s.views, [id]: { ...s.views[id], ...changes } } }))
        state.reply = (text, eventSeq) => runtime.notify('session/update', {
          sessionId: id,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
          _meta: { eventSeq, updateIndex: 0, messageId: 'first-reply', messageAt: Date.now() },
        })
        store.setState({ open: window.creationRealOpen })
        state.patch({
          messages: [], initializing: true, status: 'created',
          queue: { paused: false, submittingId: 'first', preparationId: 'prep', messages: [{ id: 'first', text: '给我写个贪吃蛇', attachments: [] }] },
        })
        window.dispatchEvent(new Event('preview:finish-session-creation'))
      }, PROTOCOL_VERSION)
      await page.locator('.session-page-header').waitFor()
      await page.locator('[data-message-id="submitting:first"]').waitFor()
      await page.evaluate(() => {
        const state = window.creationRefresh
        state.scroller = document.querySelector('.chat-scroll')
        state.tracking = true
        const sample = () => {
          if (!state.tracking) return
          state.samples.push({
            y: document.querySelector('.chat-message[data-role="user"] > .bg-primary')?.getBoundingClientRect().y,
            sameScroller: state.scroller === document.querySelector('.chat-scroll'),
            spinner: Boolean(document.querySelector('.chat-history-status')),
          })
          requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
        state.patch({ initializing: false })
      })
      const frames = () => page.evaluate(() => new Promise(resolve => {
        let remaining = 6
        const frame = () => --remaining ? requestAnimationFrame(frame) : resolve()
        requestAnimationFrame(frame)
      }))
      await frames()
      const afterUnlock = await page.evaluate(() => ({ reads: window.creationRefresh.reads, samples: window.creationRefresh.samples }))
      assert.equal(afterUnlock.reads, 0, '首条提交完成不能重新读取历史：' + JSON.stringify(afterUnlock))
      await page.evaluate(() => {
        const state = window.creationRefresh
        state.patch({
          status: 'running', queue: { paused: false, messages: [] },
          messages: [{ id: 'first-user', role: 'user', at: Date.now(), parts: [{ type: 'text', text: '给我写个贪吃蛇' }] }],
        })
        state.reply('我来编写一个', 1)
      })
      await page.locator('[data-message-id="first-reply"]').waitFor()
      await frames()
      await page.evaluate(() => window.creationRefresh.reply('可以直接玩的贪吃蛇。', 2))
      await page.locator('[data-message-id="first-reply"]').filter({ hasText: '可以直接玩的贪吃蛇' }).waitFor()
      await frames()
      const result = await page.evaluate(() => {
        const state = window.creationRefresh
        state.tracking = false
        return { reads: state.reads, samples: state.samples, navigations: performance.getEntriesByType('navigation').length }
      })
      assert.equal(result.reads, 0)
      assert.ok(result.samples.length >= 12)
      for (const sample of result.samples) {
        assert.ok(sample.sameScroller, '模型回复不能重挂消息滚动区')
        assert.ok(!sample.spinner, '首条回复前不能插入历史加载提示')
        assert.ok(Math.abs(sample.y - initial.y) < 0.02, '气泡逐帧原位：' + JSON.stringify(sample))
      }
      assert.equal(result.navigations, 1, '模型回复不刷新页面')

      // 真正的重连与重新打开仍走真实历史读取，不能用全面关闭刷新来掩盖抖动。
      await page.evaluate(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        store.setState({ ready: false })
      })
      await frames()
      await page.evaluate(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        store.setState({ ready: true })
      })
      await page.waitForFunction(() => window.creationRefresh.reads === 1)
      await page.evaluate(() => window.creationRefresh.pending.shift()())
      await page.waitForFunction(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        return store.getState().views['preview-session'].loading === null
      })
      await page.evaluate(() => window.creationRouter.navigate('/'))
      await page.locator('.session-page-header').waitFor({ state: 'detached' })
      await page.evaluate(() => window.creationRouter.navigate('/sessions/preview-session'))
      await page.waitForFunction(() => window.creationRefresh.reads === 2)
      await page.evaluate(() => window.creationRefresh.pending.shift()())
      await page.waitForFunction(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        const view = store.getState().views['preview-session']
        return view.loading === null && !view.historyError
      })
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({ width, reducedMotion, frames: result.samples.length, reconnectAndReopenReads: 2, result: 'passed' }))
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
