/**
 * [INPUT]: 真实发送编排、会话页、消息气泡和生产样式，复用隔离预览运行时。
 * [OUTPUT]: 验证新消息上抛回落、首条与后续时序、快速回执交接、排队和插队的中间帧、历史不重播、取消清理和减少动态效果。
 * [POS]: node apps/web/test/message-arrival.browser.mjs；覆盖宽窄窗口，不连接真实账号。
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
    name: 'message-arrival-fixture', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/test/session-controls-preview.ts')) return
      const marker = 'const router = createMemoryRouter(routes, { initialEntries })'
      assert.ok(source.includes(marker))
      return source.replace(marker, marker + '\nwindow.arrivalRouter = router')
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
  for (const width of [1280, 390]) {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
      await page.goto(new URL('/test/session-controls-preview.html?scene=session&idle', server.resolvedUrls.local[0]).href)
      await page.waitForFunction(() => {
        const content = document.querySelector('.chat-history-reveal')
        return content?.dataset.transcriptRevealed === 'true' && getComputedStyle(content).opacity === '1'
      })
      await page.evaluate(async () => {
        const { useSessions: store } = await import('/src/features/sessions/store.ts')
        const { createSessionSender, reconcileSendArrival } = await import('/src/features/sessions/submission.ts')
        const state = window.arrivalTest = { animations: [], pending: new Map() }
        state.patch = change => store.setState(s => ({ views: { ...s.views, 'preview-session': reconcileSendArrival({ ...s.views['preview-session'], ...change }) } }))
        const animate = Element.prototype.animate
        Element.prototype.animate = function (...args) {
          const animation = animate.apply(this, args)
          if (this.classList.contains('message-arrival-snapshot')) { animation.pause(); state.animations.push(animation) }
          return animation
        }
        const send = createSessionSender({
          epoch: () => 1, current: () => true, view: id => store.getState().views[id],
          patch: (id, update) => store.setState(s => ({ views: { ...s.views, [id]: update(s.views[id]) } })),
          latest: async () => {},
          queue: async request => {
            if (!state.fast) await new Promise(resolve => state.pending.set(request.id, resolve))
            const view = store.getState().views[request.sessionId]
            const queued = view.status === 'running' || state.queueOnly
            state.patch(queued
              ? { queue: { ...view.queue, messages: [...view.queue.messages, { id: request.id, text: request.text, attachments: [] }] } }
              : { status: 'running', messages: [...view.messages, {
                id: 'accepted:' + request.id, queueMessageId: request.id, role: 'user', at: Date.now(),
                parts: [{ type: 'text', text: request.text }],
              }], queue: { paused: false, messages: [] } })
          },
        })
        state.send = (id, fast = false) => {
          state.fast = fast
          state.result = send('preview-session', '这是一条新发送的消息 ' + id, [], [], id)
        }
        state.accept = async id => { state.pending.get(id)(); state.pending.delete(id); await state.result }
        state.seek = time => { state.animations.at(-1).currentTime = time }
        state.finish = () => state.animations.at(-1).finish()
        state.view = () => store.getState().views['preview-session']
        state.patch({ messages: [], olderCursor: null, newerCursor: null, loading: null, status: 'idle', queue: { paused: false, messages: [] } })
      })
      const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const done = () => page.waitForFunction(() => !window.arrivalTest.view().messageArrival && !document.querySelector('.message-arrival-snapshot'))
      assert.equal(await page.locator('.message-arrival-snapshot').count(), 0, '历史挂载不播放')

      await page.evaluate(() => window.arrivalTest.send('first'))
      await frames()
      assert.equal(await page.locator('[data-message-id="submission:first"]').count(), 1, '空闲发送在本地提交时直接显示气泡')
      const motion = reducedMotion === 'no-preference'
      assert.equal(await page.locator('.message-arrival-snapshot').count(), motion ? 1 : 0, '回执前就从输入区方向入场')
      assert.equal(await page.locator('[data-message-id="submission:first"]').evaluate(n => getComputedStyle(n).visibility), motion ? 'hidden' : 'visible', '不能先露出静止的本地气泡')
      assert.equal(await page.locator('.pending-messages').count(), 0)
      await page.evaluate(() => window.arrivalTest.patch({queue: {paused:false, submittingId:'first', preparationId:'prep-first', messages:[{id:'first',text:'这是一条新发送的消息 first',attachments:[]}]}}))
      await frames()
      assert.equal(await page.locator('[data-message-id="submitting:first"]').count(), 1, '准备阶段继续由对话气泡承接')
      assert.equal(await page.locator('.pending-messages').count(), 0, '准备过程中不能闪现待发送区')
      assert.equal(await page.locator('.message-arrival-snapshot').count(), motion ? 1 : 0, '准备阶段沿用同一次入场')
      await page.evaluate(() => window.arrivalTest.accept('first'))
      if (reducedMotion === 'no-preference') {
        await page.locator('.message-arrival-snapshot').waitFor()
        const first = await page.evaluate(() => {
          const source = document.querySelector('[data-message-arrival]')
          const snapshot = document.querySelector('.message-arrival-snapshot')
          window.arrivalTest.sourceTop = source.getBoundingClientRect().top
          return {
            visibility: getComputedStyle(source).visibility,
            duration: window.arrivalTest.animations.at(-1).effect.getTiming().duration,
            hidden: snapshot.getAttribute('aria-hidden'), inert: snapshot.hasAttribute('inert'),
            duplicateIds: snapshot.querySelectorAll('[id], [data-message-id], [data-message-arrival]').length,
          }
        })
        assert.deepEqual(first, { visibility: 'hidden', duration: 260, hidden: 'true', inert: true, duplicateIds: 0 })
        assert.equal(await page.locator('.message-activity-slot').count(), 0, '气泡播放前不显示模型调用状态')
        await page.evaluate(() => window.arrivalTest.seek(260 * 0.62))
        await frames()
        const peak = await page.evaluate(() => ({
          y: new DOMMatrix(getComputedStyle(document.querySelector('.message-arrival-snapshot')).transform).m42,
          sourceTop: document.querySelector('[data-message-arrival]').getBoundingClientRect().top,
          before: window.arrivalTest.sourceTop,
        }))
        assert.ok(Math.abs(peak.y + 24) < 0.1, '最高点超过落点 24px')
        assert.ok(Math.abs(peak.sourceTop - peak.before) < 1, '动画不移动真实消息的布局')
        await frames()
        assert.equal(await page.locator('[data-message-id="accepted:first"]').count(), 1)
        assert.equal(await page.locator('[data-message-id="accepted:first"]').evaluate(node => getComputedStyle(node).visibility), 'hidden', '占位交接后仍只显示同一个快照')
        assert.equal(await page.evaluate(() => window.arrivalTest.animations.length), 1, '回执不重播')
        await page.evaluate(() => window.arrivalTest.finish())
      }
      await done()
      assert.equal(await page.locator('[data-message-id="accepted:first"]').evaluate(node => getComputedStyle(node).visibility), 'visible')
      if (reducedMotion === 'no-preference') await page.locator('.message-activity-slot').waitFor({ state: 'visible' })
      await page.evaluate(() => window.arrivalTest.patch({ status: 'idle' }))

      // 长历史也立即弹入，不等待贴底动画；回执在同一轮微任务完成也不能吞掉入场请求。
      await page.evaluate(() => {
        const view = window.arrivalTest.view()
        window.arrivalTest.patch({ messages: [...view.messages, ...Array.from({ length: 24 }, (_, index) => ({
          id: 'reply-' + index, role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: '用于验证长历史滚动落位的回复。'.repeat(18) }],
        }))] })
      })
      await frames()
      await page.evaluate(() => {
        document.querySelector('.chat-scroll').scrollTop = 0
        window.arrivalTest.send('fast', true)
      })
      if (reducedMotion === 'no-preference') {
        await page.locator('.message-arrival-snapshot').waitFor()
        assert.equal(await page.evaluate(() => window.arrivalTest.animations.at(-1).effect.getTiming().duration), 360)
        await page.evaluate(() => window.arrivalTest.seek(360 * 0.84))
        await frames()
        assert.ok(Math.abs(await page.locator('.message-arrival-snapshot').evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m42) + 24) < 0.1)
        await page.mouse.wheel(0, -100)
      }
      await done()
      assert.equal(await page.locator('[data-message-id="accepted:fast"]').evaluate(node => getComputedStyle(node).visibility), 'visible')
      const count = await page.evaluate(() => window.arrivalTest.animations.length)
      assert.equal(count, reducedMotion === 'reduce' ? 0 : 2)

      // 历史分页与状态刷新不带本机发送身份，不播放。
      await page.evaluate(() => {
        const view = window.arrivalTest.view()
        window.arrivalTest.patch({ messages: [{ id: 'older', role: 'user', at: 1, parts: [{ type: 'text', text: '过去的消息' }] }, ...view.messages] })
      })
      await frames()
      assert.equal(await page.evaluate(() => window.arrivalTest.animations.length), count)

      // 运行中无论队列是否为空，新消息都只入队，不在对话里闪气泡。
      for (const waiting of [false, true]) {
        await page.evaluate(waiting => {
          window.arrivalTest.patch({ status: 'running', queue: { paused: false, messages: waiting ? [{ id: 'waiting', text: '已在排队', attachments: [] }] : [] } })
          window.arrivalTest.send('queued')
        }, waiting)
        await frames()
        assert.equal(await page.locator('.message-arrival-snapshot').count(), 0, '回执前也不能闪排队气泡')
        assert.equal(await page.locator('[data-message-id$="queued"]').count(), 0)
        await page.evaluate(() => window.arrivalTest.accept('queued'))
        await frames()
        assert.equal(await page.locator('.message-arrival-snapshot').count(), 0, '排队消息不弹入对话')
        assert.equal(await page.locator('[data-message-id$="queued"]').count(), 0, '排队消息不出现在对话气泡中')
        assert.equal(await page.evaluate(() => window.arrivalTest.animations.length), count)
      }
      await page.evaluate(() => window.arrivalTest.patch({ status: 'idle', queue: { paused: false, messages: [] } }))

      // running 滞后、队首仍在提交：新消息没有占位、快照或贴底请求。
      const snapshot = page.locator('.message-arrival-snapshot')
      await page.evaluate(() => {
        const state = window.arrivalTest
        state.patch({ queue: { paused: false, submittingId: 'prior', preparationId: 'prep', messages: [{ id: 'prior', text: '上一条', attachments: [] }] } })
        state.queueOnly = true
        state.send('behind')
      })
      await frames()
      assert.equal(await page.locator('[data-message-id="submission:behind"]').count(), 0)
      assert.equal(await snapshot.count(), 0)
      assert.equal(await page.evaluate(() => window.arrivalTest.view().scrollTarget), undefined)
      await page.evaluate(() => window.arrivalTest.accept('behind'))
      await frames()
      assert.equal(await page.locator('.pending-text').count(), 2)
      assert.equal(await page.locator('[data-message-id="submitting:prior"]').count(), 0)
      // 引擎遇忙释放队首后再试；同一条消息始终留在原处，不能只验证最终帧。
      for (const submittingId of [undefined, 'prior', undefined]) {
        await page.evaluate(id => { const s = window.arrivalTest; s.patch({ queue: { ...s.view().queue, submittingId: id, preparationId: id && 'retry' } }) }, submittingId)
        await frames()
        assert.equal(await page.locator('.pending-text').count(), 2)
        assert.equal(await page.locator('[data-message-id="submitting:prior"]').count(), 0)
        assert.equal(await page.evaluate(() => window.arrivalTest.animations.length), count)
      }

      // 两条同文消息。插队从占位、交给引擎，到回退或确认，每个阶段单独提交一帧。
      await page.evaluate(() => {
        const state = window.arrivalTest
        state.steerStage = stage => {
          const inflight = stage === 'claim' || stage === 'dispatch'
          const marked = stage === 'dispatch' || stage === 'accepted'
          const item = id => ({ id, text: '你好', attachments: [], ...(marked && id === 'b' ? { steer: { state: 'pending', order: 1 } } : {}) })
          state.patch({ status: 'running', queue: { paused: false, messages: (stage === 'returned' ? ['b', 'a'] : ['a', 'b']).map(item),
            ...(inflight ? { submittingId: 'b' } : {}), ...(stage === 'dispatch' ? { dispatchingId: 'b' } : {}) } })
        }
      })
      for (const stage of ['claim', 'dispatch', 'returned', 'claim', 'dispatch', 'accepted']) {
        await page.evaluate(stage => window.arrivalTest.steerStage(stage), stage)
        await frames()
        assert.equal(await page.locator('.pending-text').count(), stage === 'accepted' ? 1 : 2, stage)
        assert.equal(await page.locator('[data-message-id="submitting:b"]').count(), 0, stage)
        assert.equal(await page.locator('[data-message-id="steer:b"]').count(), stage === 'accepted' ? 1 : 0, stage)
        assert.equal(await page.evaluate(() => window.arrivalTest.animations.length), count, stage)
      }

      // 动画先结束也不应把直发预览移回队列；另一窗口抢先开启一轮时才纠正为排队。
      await page.evaluate(() => {
        window.arrivalTest.patch({ status: 'idle', queue: { paused: false, messages: [] } })
        window.arrivalTest.send('race')
      })
      await frames()
      assert.equal(await snapshot.count(), motion ? 1 : 0)
      if (motion) await page.evaluate(() => window.arrivalTest.finish())
      await done()
      assert.equal(await page.locator('[data-message-id="submission:race"]').count(), 1)
      assert.equal(await page.locator('.pending-messages').count(), 0)
      await page.evaluate(() => window.arrivalTest.accept('race'))
      await frames()
      assert.equal(await snapshot.count(), 0)
      assert.equal(await page.locator('.pending-text').count(), 1)
      assert.equal(await page.locator('[data-message-id="submission:race"], [data-message-id="submitting:race"]').count(), 0)
      assert.equal(await page.evaluate(() => window.arrivalTest.animations.length), count + (motion ? 1 : 0))
      await page.evaluate(() => {
        window.arrivalTest.queueOnly = false
        window.arrivalTest.patch({ queue: { paused: false, messages: [] } })
      })

      // 离开页面取消未完成的快照；返回时也不能把旧请求重播。
      await page.evaluate(() => window.arrivalTest.send('leave', true))
      if (reducedMotion === 'no-preference') await page.locator('.message-arrival-snapshot').waitFor()
      await page.evaluate(() => window.arrivalRouter.navigate('/'))
      await done()
      await page.evaluate(() => window.arrivalRouter.navigate('/sessions/preview-session'))
      await page.locator('.chat-history-reveal[data-transcript-revealed="true"]').waitFor()
      await frames()
      assert.equal(await page.locator('.message-arrival-snapshot').count(), 0)
      assert.deepEqual(errors, [])
      console.log('发送气泡动画通过', { width, reducedMotion })
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
