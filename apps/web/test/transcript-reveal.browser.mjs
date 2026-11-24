/**
 * [INPUT]: 真实会话页、贴底库和生产样式，复用隔离预览并控制历史读取完成时机。
 * [OUTPUT]: 逐帧验证已有历史不等刷新且无切换加载提示、两帧定位后淡入、首次读取与迟到响应隔离，以及分页与流式更新不重播。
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
        const history = id => Array.from({ length: 36 }, (_, i) => ({
          id: id + '-' + i, role: i % 2 ? 'assistant' : 'user', at: Date.now(),
          parts: [{ type: 'text', text: '第 ' + (i + 1) + ' 条历史消息。\n\n' + '这段正文用于验证切换时先定位再淡入。'.repeat(12) }],
        }))
        const views = Object.fromEntries(['preview-weekly', 'preview-login', 'preview-cold', 'preview-cold-next', 'preview-error'].map(id => [id, {
          ...base, id, readingMemory: { sessionId: id, expanded: new Set() }, status: 'idle', loading: null, initializing: false,
          olderCursor: null, newerCursor: null, queue: { paused: false, messages: [] },
          messages: id.startsWith('preview-cold') || id === 'preview-error' ? [] : history(id),
        }]))
        store.setState({
          views: { ...store.getState().views, ...views },
          open: async id => {
            const cached = store.getState().views[id].messages.length > 0
            state.patch(id, { loading: cached ? 'refresh' : 'latest' })
            const error = await new Promise(resolve => state.pending.set(id, resolve))
            state.patch(id, { loading: null, ...(error ? { historyError: '历史读取失败' } : !cached ? { messages: history(id) } : {}) })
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
              spinner: [...document.querySelectorAll('.chat-history-status')].some(node => node.checkVisibility()),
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
      await shown()
      assert.equal(await page.evaluate(() => window.transcriptMotion.pending.has('preview-weekly')), true, '已有历史必须在刷新完成之前显示')
      assert.equal((await hidden()).spinner, false, '切换会话不插入加载提示')
      const samples = (await page.evaluate(() => window.transcriptMotion.stop())).filter(sample => sample.message?.startsWith('preview-weekly-'))
      assert.ok(samples.some(sample => !sample.revealed))
      assert.ok(samples.filter(sample => !sample.revealed).length <= 3, '初始定位只交接两帧，不等待后台刷新或 500ms 稳定窗口')
      assert.ok(samples.every(sample => !sample.spinner), '切换全过程不闪现加载提示')
      const visible = samples.filter(sample => sample.revealed)
      assert.ok(visible.length > 0)
      assert.ok(visible.every(sample => Math.abs(sample.distance) <= 2), '历史显示前必须完成贴底：' + JSON.stringify(visible))
      assert.ok(samples.every(sample => sample.transform === 'none'), '切换不添加上下位移')
      assert.ok(samples.every(sample => sample.inputOpacity === '1' && sample.headerOpacity === '1'), '输入区与页头不参与淡入')
      assert.equal(visible.some(sample => sample.opacity > 0 && sample.opacity < 1), reducedMotion === 'no-preference')
      assert.equal(await page.locator('.chat-history-reveal').evaluate(node => getComputedStyle(node).transitionDuration), reducedMotion === 'reduce' ? '0s' : '0.3s')
      assert.ok(await page.locator('.chat-message').evaluateAll(nodes => nodes.every(node => getComputedStyle(node).opacity === '1')), '不对单条消息分别播放')

      // 后台刷新结束不重挂内容或重播淡入。
      await page.evaluate(() => {
        const state = window.transcriptMotion
        state.content = document.querySelector('.chat-history-reveal')
        state.start()
      })
      await finish('preview-weekly')
      await frames()
      assert.equal(await page.evaluate(() => window.transcriptMotion.content === document.querySelector('.chat-history-reveal')), true)
      assert.ok((await page.evaluate(() => window.transcriptMotion.stop())).every(sample => sample.revealed && sample.opacity === 1))

      // 已显示的同一会话不能因为历史翻页或新回复重新隐藏。
      await page.evaluate(() => {
        const state = window.transcriptMotion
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

      // 首次没有历史时不显示转圈；读完后先贴底再淡入。
      await page.evaluate(() => window.transcriptMotion.start())
      await navigate('preview-cold')
      await loading('preview-cold')
      await frames()
      assert.deepEqual(await hidden(), { opacity: '0', visibility: 'hidden', laidOut: false, spinner: false })
      await finish('preview-cold')
      await shown()
      const cold = (await page.evaluate(() => window.transcriptMotion.stop())).filter(sample => sample.message?.startsWith('preview-cold-'))
      assert.ok(cold.some(sample => sample.revealed))
      assert.ok(cold.filter(sample => sample.revealed).every(sample => Math.abs(sample.distance) <= 2), '首次历史显示前也必须完成贴底')
      assert.ok(cold.every(sample => !sample.spinner))

      // 前一个会话的迟到完成不能提前揭示正在读取的下一个会话。
      await navigate('preview-login')
      await loading('preview-login')
      await frames(2)
      await navigate('preview-cold-next')
      await loading('preview-cold-next')
      await finish('preview-login')
      await frames()
      assert.equal((await hidden()).opacity, '0')
      assert.equal((await hidden()).spinner, false)
      await finish('preview-cold-next')
      await shown()
      assert.ok((await page.locator('.chat-message').first().getAttribute('data-message-id')).startsWith('preview-cold-next-'))

      await navigate('preview-error')
      await loading('preview-error')
      await page.evaluate(() => window.transcriptMotion.finish('preview-error', true))
      await shown()
      await page.locator('.chat-history-reveal [role="alert"]').waitFor()
      await navigate('preview-weekly'); await loading('preview-weekly'); await finish('preview-weekly'); await shown()
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        const id = 'preview-weekly', view = useSessions.getState().views[id], queueId = 'sent-here'
        window.transcriptMotion.patch(id, { status: 'running', messageArrival: { id: queueId, first: false }, scrollTarget: {messageId:null}, messages: [
          ...view.messages, { id: 'local-question', queueMessageId: queueId, at: Date.now(), role: 'user', parts: [{type:'text', text:'检查项目代码结构'}] },
        ] })
      })
      const questionOffset = () => page.locator('[data-message-id="local-question"]').evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-scroll').getBoundingClientRect().top)
      await page.waitForFunction(() => {
        const s = document.querySelector('.chat-scroll'), q = s.querySelector('[data-message-id="local-question"]')
        return q && !document.querySelector('.message-arrival-snapshot') && Math.abs(q.getBoundingClientRect().top - s.getBoundingClientRect().top - Math.min(112, Math.max(48, .18 * s.clientHeight))) < 3
      })
      const before = await questionOffset()
      const switchTo = async id => { await navigate(id); await loading(id); await finish(id); await shown() }
      await switchTo('preview-login')
      assert.equal(await page.locator('.chat-history-reveal').evaluate(el => el.style.minHeight), '', '另一会话不继承留白')
      await switchTo('preview-weekly')
      assert.ok(Math.abs(await questionOffset() - before) <= 3, '切回后提问仍在原高度')
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        const id = 'preview-weekly', v = useSessions.getState().views[id]
        const calls = {
          inspecting: { id:'inspecting', name:'Bash', title:'长记录', status:'completed', input:{command:'pwd', lines:Array.from({length:180}, (_, i) => '日志行-' + (i + 1))}, output:'完成' },
          sibling: { id:'sibling', name:'Bash', title:'短记录', status:'completed', input:{command:'pwd'}, output:'另一个调用' },
        }
        window.transcriptMotion.patch(id, { toolCalls: { ...v.toolCalls, ...calls }, messages:[...v.messages, {id:'tool-reply', role:'assistant', at:Date.now(), parts:Object.keys(calls).map(toolCallId => ({type:'tool_call', toolCallId}))}] })
      })
      const tool = page.locator('[data-reading-tool="inspecting"]'), button = tool.locator('button.execution-tool-trigger')
      const sibling = page.locator('[data-reading-tool="sibling"] button.execution-tool-trigger')
      await sibling.click()
      await button.click()
      const record = tool.locator('pre').last()
      assert.ok(!(await record.textContent()).includes('日志行-150'))
      await tool.locator('.tool-show-more').click()
      const lineTop = () => record.evaluate(el => {
        const text = el.firstChild, start = text.textContent.indexOf('日志行-150')
        if (start < 0) throw Error('第 150 行未恢复')
        const range = document.createRange(); range.setStart(text, start); range.setEnd(text, start + 7)
        return range.getBoundingClientRect().top - el.closest('.chat-scroll').getBoundingClientRect().top
      })
      await frames(); await tool.evaluate((el, delta) => { el.closest('.chat-scroll').scrollTop += delta }, await lineTop() - 100)
      const toolOffset = () => tool.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-scroll').getBoundingClientRect().top)
      await frames(); const reading = await toolOffset(), line = await lineTop()
      assert.ok(Math.abs(line - 100) <= 3, '第 150 行确实在屏幕上')
      for (const finishWhileAway of [false, true]) {
        await switchTo('preview-login')
        if (finishWhileAway) await page.evaluate(async () => {
          const { useSessions } = await import('/src/features/sessions/store.ts')
          const id = 'preview-weekly', v = useSessions.getState().views[id]
          window.transcriptMotion.patch(id, {status:'idle',messages:v.messages.map(m => m.id === 'tool-reply' ? {...m, endedAt:Date.now(), parts:[...m.parts, {type:'text',text:'检查完成'}]} : m)})
        })
        await switchTo('preview-weekly')
        assert.equal(await button.getAttribute('aria-expanded'), 'true', '切回时仍展开所读调用')
        assert.equal(await sibling.getAttribute('aria-expanded'), 'true', '屏幕外的第二条调用也保持展开')
        assert.ok(Math.abs(await lineTop() - line) <= 3, '全文里的第 150 行留在原位')
        const after = await toolOffset()
        assert.ok(Math.abs(after - reading) <= 3, '正在读的记录不跳动：' + reading + ' → ' + after)
      }
      // 两条同时在屏幕里：阅读上面那条时，后台追加在它末尾的行不应把视口推向下面那条。
      await sibling.evaluate(el => { const s = el.closest('.chat-scroll'); s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 180 })
      await frames()
      const hit = await tool.evaluate(el => {
        const r = el.getBoundingClientRect(), s = el.closest('.chat-scroll').getBoundingClientRect()
        return { x: r.x + 16, y: Math.min(r.bottom, s.bottom) - 8 }
      })
      await page.mouse.click(hit.x, hit.y)
      const upperTop = await toolOffset()
      await switchTo('preview-login')
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        const id = 'preview-weekly', v = useSessions.getState().views[id], call = v.toolCalls.inspecting
        window.transcriptMotion.patch(id, { toolCalls: { ...v.toolCalls, inspecting: { ...call, input: { ...call.input, lines: [...call.input.lines, ...Array(15).fill('追加记录')] } } } })
      })
      await switchTo('preview-weekly')
      assert.ok(Math.abs(await toolOffset() - upperTop) <= 3, '同时可见时恢复刚读过的上方调用，而不是下面那条')
      await sibling.click()
      await switchTo('preview-login'); await switchTo('preview-weekly')
      assert.equal(await sibling.getAttribute('aria-expanded'), 'false', '已经收起的调用不应重新打开')
      assert.equal(await button.getAttribute('aria-expanded'), 'true', '收起另一条不会丢掉长记录')
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({ width, reducedMotion, fadeFrames: visible.length, result: 'passed' }))
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
